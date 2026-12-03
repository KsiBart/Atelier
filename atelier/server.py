"""HTTP + websocket API the UI talks to. Listens on 127.0.0.1 only: nothing is reachable from the network.

REST
  GET    /api/models                 catalog with install state
  POST   /api/models/{id}/install    start a download / install
  GET    /api/jobs                   all jobs, newest first
  POST   /api/jobs                   {kind, model, params} -> job
  POST   /api/jobs/{id}/cancel
  DELETE /api/jobs/{id}              removes the job and its files
  POST   /api/jobs/{id}/reveal       shows the output in Finder
  PUT    /api/uploads/{name}         raw file body -> {"name": stored name}
  GET    /api/system                 monitor snapshot
  GET|PUT /api/settings
Websocket
  /api/events                        {"type": "job", "job": {...}} and {"type": "system", ...} every second
Static
  /outputs/..., /uploads/..., and the UI at /
"""

import asyncio
import re
import subprocess
import uuid
from collections import deque
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles

from . import config, models, monitor
from .jobs import Queue

UI = Path(__file__).parent / "ui"
MAX_UPLOAD = 4 * 2**30  # 4 GB: long source videos for face swap

app = FastAPI(title="Atelier")
queue = Queue()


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


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    queue.cancel(job_id)
    return {"ok": True}


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    queue.delete(job_id)
    return {"ok": True}


@app.post("/api/jobs/{job_id}/reveal")
def reveal_job(job_id: str):
    job = queue.jobs.get(job_id)
    if not job or not job.outputs:
        raise HTTPException(404)
    subprocess.run(["open", "-R", str(config.OUTPUTS / job.outputs[0])])
    return {"ok": True}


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


@app.get("/api/settings")
def get_settings():
    return config.settings()


@app.put("/api/settings")
async def put_settings(request: Request):
    return config.save_settings(await request.json())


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
