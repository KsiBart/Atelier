"""Logs that survive a crash, kept on this Mac only (logs/ in the data folder, 14 days; never sent anywhere).

- logs/app-YYYY-MM-DD.log: runs, jobs (model, sizes, time, result, memory every 5 s while running), Python errors
  from any thread. No prompts or pictures.
- logs/crash.log: every thread's stack when the process dies hard (segfault, abort in Metal or MLX), via faulthandler.
- logs/running.json: a marker that exists only while the app runs. If it is still there at the next start, the last
  run did not end cleanly (macOS killed it for memory, a hard crash, power loss): `last_crash()` says what was running.
"""

import atexit
import datetime
import faulthandler
import json
import logging
import os
import platform
import signal
import sys
import threading
import time
from pathlib import Path

import psutil

from . import config

log = logging.getLogger("atelier")
KEEP_DAYS = 14
_marker: dict = {}
_crash_file = None  # faulthandler needs the file open for the life of the process
_last: dict | None = None  # what the previous run left behind, until dismissed
_stopped = threading.Event()
_shared = False  # another copy is running on the same data folder: leave its marker alone


def _logs() -> Path:
    return config.LOGS


def _mem() -> str:
    vm = psutil.virtual_memory()
    from .engines.memory import _footprint  # RSS misses GPU buffers: it showed 16 GB while the app held 132 GB

    rss = _footprint(psutil.Process())
    return f"app {rss / 2**30:.1f} GB, system {vm.used / 2**30:.0f}/{vm.total / 2**30:.0f} GB used, swap {psutil.swap_memory().used / 2**30:.1f} GB"


_marker_lock = threading.Lock()  # the memory-log thread and job workers save it at the same time


def _save_marker():
    with _marker_lock:
        _marker["memory"], _marker["at"] = _mem(), time.time()
        tmp = _logs() / "running.json.tmp"
        tmp.write_text(json.dumps(_marker))
        tmp.replace(_logs() / "running.json")


def start(version: str):
    """Call once, first thing in the app: sets up the log file, crash hooks and the running marker."""
    global _crash_file, _last
    logs = _logs()
    logs.mkdir(parents=True, exist_ok=True)
    cutoff = time.time() - KEEP_DAYS * 86400
    for old in logs.glob("app-*.log"):
        if old.stat().st_mtime < cutoff:
            old.unlink(missing_ok=True)
    handler = logging.FileHandler(logs / f"app-{datetime.date.today()}.log")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(threadName)s: %(message)s"))
    log.addHandler(handler)
    log.setLevel(logging.INFO)

    _crash_file = open(logs / "crash.log", "a")
    faulthandler.enable(_crash_file, all_threads=True)
    sys.excepthook = lambda t, e, tb: log.error("uncaught error", exc_info=(t, e, tb))
    threading.excepthook = lambda a: log.error("uncaught error in thread %s", a.thread and a.thread.name, exc_info=(a.exc_type, a.exc_value, a.exc_traceback))

    global _shared
    previous = logs / "running.json"
    try:
        prev = json.loads(previous.read_text()) if previous.exists() else None
    except ValueError:
        prev = {}
    deadline = time.time() + 8  # a restart starts the new copy while the old one is still finishing its shutdown
    while prev is not None and _alive(prev) and time.time() < deadline:
        time.sleep(0.25)
    if prev is not None and _alive(prev):
        _shared = True  # e.g. a second launch that will fail on the port: not a crash
        log.warning("another copy (pid %s) is running on this data folder", prev.get("pid"))
        return
    if prev is not None:
        _last = prev
        _last["dismissed"] = False
        log.warning("the previous run (pid %s, started %s) did not end cleanly; running then: %s; last memory: %s",
                    _last.get("pid"), _stamp(_last.get("started")), _last.get("jobs") or "nothing", _last.get("memory"))
    elif (logs / "last-crash.json").exists():
        _last = json.loads((logs / "last-crash.json").read_text())
    if _last is not None:
        (logs / "last-crash.json").write_text(json.dumps(_last))

    _marker.update(pid=os.getpid(), started=time.time(), version=version, jobs={})
    _save_marker()
    atexit.register(stop)
    signal.signal(signal.SIGTERM, _on_term)  # uvicorn re-raises SIGTERM after its shutdown, which skips atexit
    log.info("start %s %s, macOS %s, %s, pid %s; %s", config.DISPLAY_NAME, version, platform.mac_ver()[0],
             config.TIER.get("chip"), os.getpid(), _mem())
    threading.Thread(target=_sample, daemon=True, name="memory-log").start()


def shared() -> bool:
    """Another copy of the app runs on this data folder (it owns the marker and its jobs)."""
    return _shared


def stop():
    if _stopped.is_set():
        return
    _stopped.set()
    log.info("stop (clean exit); %s", _mem())
    if not _shared:
        (_logs() / "running.json").unlink(missing_ok=True)


def _on_term(signum, frame):
    stop()
    signal.signal(signum, signal.SIG_DFL)
    signal.raise_signal(signum)


def _alive(marker: dict) -> bool:
    """The process that wrote the marker still runs (same pid, started no later than the marker says)."""
    try:
        p = psutil.Process(marker["pid"])
        return p.create_time() <= marker.get("started", 0) + 5 and p.status() != psutil.STATUS_ZOMBIE  # exited, not yet reaped
    except (KeyError, TypeError, psutil.Error):
        return False


def _sample():
    while True:
        time.sleep(5)
        if _marker["jobs"]:
            _save_marker()
            log.info("running %s; %s", ", ".join(_marker["jobs"]), _marker["memory"])


def job_started(job, model):
    if not _marker or _shared:
        return  # tests and tools that never call start()
    p = job.params
    size = f"{p.get('width')}x{p.get('height')}" if p.get("width") else ""
    _marker["jobs"][job.id] = {"kind": job.kind, "model_id": job.model, "model": model.name, "started": job.started, "fast": bool(p.get("fast")), "size": size}
    _save_marker()
    log.info("job %s start: %s %s %s %s", job.id, job.kind, model.name, size, "fast" if p.get("fast") else "")


def job_finished(job):
    if not _marker or _shared or _marker["jobs"].pop(job.id, None) is None:
        return
    _save_marker()
    took = f"{job.finished - job.started:.0f} s" if job.started and job.finished else ""
    log.info("job %s %s %s%s; %s", job.id, job.state, took, f": {job.error}" if job.error else "", _marker["memory"])


def last_crash() -> dict | None:
    """What was running when the previous run died, for the banner; None once dismissed or if it ended cleanly."""
    if not _last or _last.get("dismissed"):
        return None
    # each job with its id: the UI hides the note on the screen that shows that job's own error card
    return {"started": _last.get("started"), "at": _last.get("at"), "jobs": [{**j, "id": i} for i, j in (_last.get("jobs") or {}).items()]}


def lost_jobs() -> dict:
    """The jobs that were running when the previous run died: id -> {kind, model, ...}."""
    return dict((_last or {}).get("jobs") or {}) if _last and not _last.get("recorded") else {}


def mark_recorded():
    if _last is not None:
        _last["recorded"] = True
        (_logs() / "last-crash.json").write_text(json.dumps(_last))


def dismiss():
    if _last is not None:
        _last["dismissed"] = True
        (_logs() / "last-crash.json").write_text(json.dumps(_last))


def _stamp(t) -> str:
    return datetime.datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M:%S") if t else "?"
