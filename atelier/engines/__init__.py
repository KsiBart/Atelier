"""Engines turn a job into output files. Each engine is a module with one class implementing `Engine`.

An engine is imported only when its first job runs, so the app starts fast and a broken engine
(for example a missing optional dependency) does not take the others down.

To add an engine: write `atelier/engines/<name>.py` with a class `Engine`, add it to ENGINES below,
then add models that use it to atelier/models.py.
"""

import importlib
import threading
from concurrent.futures import ThreadPoolExecutor
import time
from pathlib import Path
from typing import Callable, Protocol

from .. import config

ENGINES = {
    "mlx_image": "atelier.engines.mlx_image",
    "ltx_video": "atelier.engines.ltx_video",
    "facefusion": "atelier.engines.facefusion",
    "mlx_upscale": "atelier.engines.mlx_upscale",
}

Progress = Callable[..., None]  # progress(fraction_0_to_1, stage_text=""); raises jobs.Cancelled when cancelled


class Engine(Protocol):
    def run(self, job, model, progress: Progress) -> list[Path]:
        """Run the job; return the files written under config.OUTPUTS."""

    def unload(self) -> None:
        """Free memory held by loaded weights."""


_loaded: dict[str, Engine] = {}
PREVIEWS: dict[str, bytes] = {}  # job id -> newest step preview (JPEG) while it runs; served at /api/jobs/<id>/preview
_lock = threading.Lock()  # jobs can run in parallel (Settings → parallel jobs), one per engine


def get(name: str, busy: set[str] = frozenset()) -> Engine:
    """The engine, loaded on first use. With keep_models_loaded off, other idle engines are unloaded first;
    engines in `busy` are running a job and are never unloaded."""
    with _lock:
        idle = {} if name in _loaded or config.settings()["keep_models_loaded"] else {n: _loaded.pop(n) for n in list(_loaded) if n not in busy}
        if name not in _loaded:
            _loaded[name] = importlib.import_module(ENGINES[name]).Engine()
        engine = _loaded[name]
    for other, e in idle.items():  # outside the lock: on_own_thread takes it too
        on_own_thread(other, e.unload)
    return engine


_threads: dict[str, ThreadPoolExecutor] = {}


def on_own_thread(name: str, fn, *args):
    """Run fn on the engine's own thread and wait. MLX (and Metal) tie GPU streams to the thread that created them:
    an engine loaded on one thread and run on another fails with "There is no Stream(gpu, 0) in current thread".
    The queue's workers change from job to job, so each engine keeps one thread for life; exceptions (Cancelled
    too) come back to the caller unchanged."""
    with _lock:
        pool = _threads.setdefault(name, ThreadPoolExecutor(max_workers=1, thread_name_prefix=f"engine-{name}"))
    return pool.submit(fn, *args).result()


def loaded() -> list[dict]:
    """Engines holding weights right now, with the GPU memory their framework reports. Never imports a framework."""
    import sys

    out = []
    for name in _loaded:
        mem = None
        if name == "mlx_image" and "mlx.core" in sys.modules:
            mem = sys.modules["mlx.core"].get_active_memory()
        elif name == "ltx_video" and "torch" in sys.modules:
            mem = sys.modules["torch"].mps.current_allocated_memory()
        out.append({"name": name, "memory": mem})
    return out


def unload_all() -> None:
    with _lock:
        engines = dict(_loaded)
        _loaded.clear()
    for name, engine in engines.items():
        on_own_thread(name, engine.unload)


def output_path(job, suffix: str, index: int = 0) -> Path:
    """outputs/YYYY-MM-DD/<job id>[-n].<suffix>"""
    day = config.OUTPUTS / time.strftime("%Y-%m-%d")
    day.mkdir(exist_ok=True)
    return day / f"{job.id}{f'-{index}' if index else ''}.{suffix}"
