"""Engines turn a job into output files. Each engine is a module with one class implementing `Engine`.

An engine is imported only when its first job runs, so the app starts fast and a broken engine
(for example a missing optional dependency) does not take the others down.

To add an engine: write `atelier/engines/<name>.py` with a class `Engine`, add it to ENGINES below,
then add models that use it to atelier/models.py.
"""

import importlib
import time
from pathlib import Path
from typing import Callable, Protocol

from .. import config

ENGINES = {
    "mlx_image": "atelier.engines.mlx_image",
    "ltx_video": "atelier.engines.ltx_video",
    "facefusion": "atelier.engines.facefusion",
}

Progress = Callable[..., None]  # progress(fraction_0_to_1, stage_text=""); raises jobs.Cancelled when cancelled


class Engine(Protocol):
    def run(self, job, model, progress: Progress) -> list[Path]:
        """Run the job; return the files written under config.OUTPUTS."""

    def unload(self) -> None:
        """Free memory held by loaded weights."""


_loaded: dict[str, Engine] = {}


def get(name: str) -> Engine:
    if name not in _loaded:
        if not config.settings()["keep_models_loaded"]:
            unload_all()
        _loaded[name] = importlib.import_module(ENGINES[name]).Engine()
    return _loaded[name]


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
    for engine in _loaded.values():
        engine.unload()
    _loaded.clear()


def output_path(job, suffix: str, index: int = 0) -> Path:
    """outputs/YYYY-MM-DD/<job id>[-n].<suffix>"""
    day = config.OUTPUTS / time.strftime("%Y-%m-%d")
    day.mkdir(exist_ok=True)
    return day / f"{job.id}{f'-{index}' if index else ''}.{suffix}"
