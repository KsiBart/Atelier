"""HTTP + websocket API the UI talks to. Listens on 127.0.0.1 only: nothing is reachable from the network.

REST
  GET    /api/models                 catalog with install state
  POST   /api/models/{id}/install    start a download / install
  GET    /api/jobs                   all jobs, newest first
  POST   /api/jobs                   {kind, model, params} -> job
  GET    /api/jobs/{id}?wait=SECONDS one job plus "files" (absolute output paths); waits up to SECONDS for it to finish
  POST   /api/jobs/{id}/cancel
  DELETE /api/jobs/{id}?index=I      removes the job and its files (or only output I)
  POST   /api/jobs/{id}/reveal       shows the output in Finder
  POST   /api/jobs/{id}/save?index=I save dialog (Downloads first), copies output I (or all of them) there -> {"saved": [paths]}
  PUT    /api/uploads/{name}         raw file body -> {"name": stored name}
  GET    /api/system                 monitor snapshot
  GET|PUT /api/settings              {values, choices, paths, restart_needed, can_pick_folder}
  POST   /api/pick-folder            native folder dialog (app window only) -> {"path"}
  POST   /api/open/{models|data|logs} reveal a folder in Finder
  POST   /api/restart                re-exec the app (applies folder / port changes)
  POST   /api/engines/unload         free all loaded model weights
  GET    /api/hf, POST /api/hf/login {token}, POST /api/hf/logout   Hugging Face account for gated models
  GET    /api/updates                {app: release status, models: new weights + new publisher releases}
  POST   /api/updates/check          check both now
  POST   /api/updates/apply          update the app to the latest release, then restart
For agents: the running server's address is in <settings folder>/server.json; `atelier-mcp` wraps this API as MCP tools.
Requests from a web page of another origin are refused, so a website cannot drive the local API.
Websocket
  /api/events                        {"type": "job", "job": {...}} and {"type": "system", ...} every second
Static
  /outputs/..., /uploads/..., and the UI at /
"""

import asyncio
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from huggingface_hub import login, logout, whoami

from . import config, engines, models, monitor, updates
from .jobs import Queue

UI = Path(__file__).parent / "ui"
MAX_UPLOAD = 4 * 2**30  # 4 GB: long source videos for face swap

app = FastAPI(title=config.APP_NAME)
queue = Queue()


@app.middleware("http")
async def _same_origin_only(request: Request, call_next):
    """Browsers send Origin; agents and scripts don't. Refuse other sites' pages so they cannot start jobs here."""
    origin = request.headers.get("origin")
    if origin and origin != f"http://{request.headers.get('host')}":
        return JSONResponse({"detail": "cross-origin requests are not allowed"}, status_code=403)
    return await call_next(request)


@app.middleware("http")
async def _revalidate_ui(request: Request, call_next):
    """UI files change with every update: make WebKit revalidate them (cheap 304s) instead of serving a stale app."""
    response = await call_next(request)
    if not request.url.path.startswith(("/outputs/", "/uploads/")):
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.get("/api/models")
def list_models():
    return [models.status(m) for m in models.CATALOG]


@app.post("/api/models/{model_id}/install")
def install_model(model_id: str):
    model = _model(model_id)
    models.start_download(model)
    return models.status(model)


@app.get("/api/jobs")
def list_jobs():
    return sorted((asdict(j) for j in queue.jobs.values()), key=lambda j: j["created"], reverse=True)


@app.post("/api/jobs")
async def create_job(request: Request):
    body = await request.json()
    params = body.get("params") or {}
    for key in ("image", "source", "target"):  # uploaded files must exist in the uploads folder
        if params.get(key) and not _upload(params[key]).exists():
            raise HTTPException(400, f"{key}: upload not found")
    if body.get("kind") in ("image", "video") and not str(params.get("prompt", "")).strip():
        raise HTTPException(400, "prompt is required")
    model = _model(body.get("model", ""))
    if not models.is_installed(model):
        raise HTTPException(409, f"{model.name} is not installed yet")
    try:
        return asdict(queue.submit(body.get("kind"), model.id, params))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/jobs/{job_id}")
async def get_job(job_id: str, wait: float = 0):
    end = time.time() + min(max(wait, 0), 600)
    while (job := queue.jobs.get(job_id)) and job.state in ("queued", "running") and time.time() < end:
        await asyncio.sleep(0.25)
    if not job:
        raise HTTPException(404, "no such job")
    return asdict(job) | {"files": [str(config.OUTPUTS / rel) for rel in job.outputs]}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    queue.cancel(job_id)
    return {"ok": True}


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str, index: int | None = None):
    job = queue.jobs.get(job_id)
    if index is not None and not (job and 0 <= index < len(job.outputs)):
        raise HTTPException(404)
    queue.delete(job_id, index)
    return {"ok": True}


@app.post("/api/jobs/{job_id}/reveal")
def reveal_job(job_id: str):
    job = queue.jobs.get(job_id)
    if not job or not job.outputs:
        raise HTTPException(404)
    subprocess.run(["open", "-R", str(config.OUTPUTS / job.outputs[0])])
    return {"ok": True}


@app.post("/api/jobs/{job_id}/save")
async def save_job(job_id: str, index: int | None = None):
    job = queue.jobs.get(job_id)
    if not job or not job.outputs or (index is not None and not 0 <= index < len(job.outputs)):
        raise HTTPException(404)
    if save_dialog is None:
        raise HTTPException(501, "the save dialog is only in the app window")
    files = [config.OUTPUTS / rel for rel in (job.outputs if index is None else [job.outputs[index]])]
    picked = await asyncio.to_thread(save_dialog, f"{config.APP_NAME}-{files[0].name}" if len(files) == 1 else None)
    if not picked:
        return {"saved": []}
    if len(files) == 1:  # the save panel already asked before replacing a file
        targets = [Path(picked)]
    else:  # several results: into the chosen folder, never over an existing file
        targets = []
        for f in files:
            t, n = Path(picked) / f"{config.APP_NAME}-{f.name}", 1
            while t.exists() or t in targets:
                t, n = Path(picked) / f"{config.APP_NAME}-{f.stem}-{n}{f.suffix}", n + 1
            targets.append(t)
    for f, t in zip(files, targets):
        shutil.copy2(f, t)
    return {"saved": [str(t) for t in targets]}


@app.put("/api/uploads/{name}")
async def upload(name: str, request: Request):
    suffix = Path(name).suffix.lower()
    if not re.fullmatch(r"\.[a-z0-9]{1,5}", suffix):
        raise HTTPException(400, "file needs an extension")
    stored = f"{uuid.uuid4().hex[:12]}{suffix}"
    size = 0
    with open(config.UPLOADS / stored, "wb") as f:
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_UPLOAD:
                f.close()
                (config.UPLOADS / stored).unlink()
                raise HTTPException(413, "file too large")
            f.write(chunk)
    return {"name": stored}


@app.get("/api/system")
def system():
    return monitor.snapshot()


_STARTED_WITH = config.settings()  # restart-only settings take effect from these values until the app restarts
pick_folder = None  # set by app.py in window mode: () -> str | None, the native folder dialog
save_dialog = None  # set by app.py in window mode: (file name | None for a folder) -> chosen path | None


def _settings_payload():
    values = config.settings()
    return {
        "values": values,
        "choices": config.CHOICES,
        "paths": config.paths(),
        "restart_needed": any(values[k] != _STARTED_WITH[k] for k in config.RESTART_KEYS),
        "tier": config.TIER,
        "overridden": config.overridden(),
        "can_pick_folder": pick_folder is not None,
        "can_save": save_dialog is not None,
    }


@app.get("/api/settings")
def get_settings():
    return _settings_payload()


@app.put("/api/settings")
async def put_settings(request: Request):
    try:
        config.save_settings(await request.json())
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return _settings_payload()


@app.post("/api/pick-folder")
async def pick(request: Request):
    if pick_folder is None:
        raise HTTPException(501, "folder picker only in the app window")
    return {"path": await asyncio.to_thread(pick_folder)}


@app.post("/api/open/{what}")
def open_folder(what: str):
    paths = config.paths()
    if what not in ("models", "data", "logs"):
        raise HTTPException(404)
    subprocess.run(["open", paths[what]])
    return {"ok": True}


def _restart_soon():
    def _exec():
        time.sleep(0.3)  # let the response reach the UI
        os.execv(sys.executable, [sys.executable, "-m", "atelier.app", *sys.argv[1:]])

    threading.Thread(target=_exec, daemon=True).start()


def _refuse_while_running():
    if any(j.state == "running" for j in queue.jobs.values()):
        raise HTTPException(409, "a job is running; cancel it or wait")


@app.post("/api/restart")
def restart():
    _refuse_while_running()
    _restart_soon()
    return {"ok": True}


@app.get("/api/updates")
def get_updates():
    return {"app": updates.status(), "models": models.updates()}


@app.post("/api/updates/check")
async def check_updates():
    app_status = await asyncio.to_thread(updates.check, True)
    try:
        model_news = await asyncio.to_thread(models.check_updates)
    except Exception as e:
        model_news = models.updates() | {"errors": [f"{type(e).__name__}: {e}"]}
    return {"app": app_status, "models": model_news}


@app.post("/api/updates/apply")
async def apply_update():
    _refuse_while_running()
    try:
        await asyncio.to_thread(updates.apply)
    except RuntimeError as e:
        raise HTTPException(409, str(e))
    _restart_soon()
    return {"ok": True}


@app.post("/api/engines/unload")
def unload_engines():
    if any(j.state == "running" for j in queue.jobs.values()):
        raise HTTPException(409, "a job is running; cancel it or wait")
    engines.unload_all()
    return {"ok": True}


@app.get("/api/hf")
def hf_status():
    try:
        return {"user": whoami()["name"]}
    except Exception:  # not signed in, or offline
        return {"user": None}


@app.post("/api/hf/login")
async def hf_login(request: Request):
    token = (await request.json()).get("token", "").strip()
    if not token.startswith("hf_"):
        raise HTTPException(400, "a Hugging Face token starts with hf_")
    try:
        await asyncio.to_thread(login, token=token, add_to_git_credential=False)
    except Exception as e:
        raise HTTPException(400, f"sign-in failed: {e}")
    return hf_status()


@app.post("/api/hf/logout")
def hf_logout():
    logout()
    return {"user": None}


history: deque = deque(maxlen=180)  # last 3 minutes of monitor snapshots, so graphs are full when the UI opens
_inboxes: set[asyncio.Queue] = set()


async def _sample_forever():
    while True:
        snap = {"type": "system", **await asyncio.to_thread(monitor.snapshot)}
        history.append(snap)
        for inbox in list(_inboxes):
            inbox.put_nowait(snap)
        await asyncio.sleep(1)


@app.on_event("startup")
async def _start_sampler():
    asyncio.create_task(_sample_forever())
    updates.start_background_checks()
    models.start_background_checks()


@app.websocket("/api/events")
async def events(ws: WebSocket):
    await ws.accept()
    loop = asyncio.get_running_loop()
    inbox: asyncio.Queue = asyncio.Queue()

    def on_job(job: dict):  # called from the worker thread
        loop.call_soon_threadsafe(inbox.put_nowait, {"type": "job", "job": job})

    queue.listen(on_job)
    _inboxes.add(inbox)
    try:
        await ws.send_json({"type": "history", "items": list(history)})
        while True:
            await ws.send_json(await inbox.get())
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        _inboxes.discard(inbox)
        queue.unlisten(on_job)


def _model(model_id: str):
    if model_id not in models.BY_ID:
        raise HTTPException(404, f"unknown model {model_id}")
    return models.BY_ID[model_id]


def _upload(name: str) -> Path:
    path = (config.UPLOADS / name).resolve()
    if path.parent != config.UPLOADS.resolve():
        raise HTTPException(400, "bad upload name")
    return path


app.mount("/outputs", StaticFiles(directory=config.OUTPUTS), name="outputs")
app.mount("/uploads", StaticFiles(directory=config.UPLOADS), name="uploads")
app.mount("/", StaticFiles(directory=UI, html=True), name="ui")
