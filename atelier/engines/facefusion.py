"""Face swap with FaceFusion (https://github.com/facefusion/facefusion, OpenRAIL-AS licence).

FaceFusion is not vendored. It is cloned into <home>/engines/facefusion with its own virtualenv and run
headless as a subprocess, so its dependencies never mix with ours. Its content filter stays on: Atelier
does not patch or bypass it.

Params: source (uploaded face image), target (uploaded image or video), enhance (bool, adds face_enhancer).
"""

import re
import subprocess
from pathlib import Path

from .. import config
from . import output_path

VERSION = "3.9.2"
DIR = config.ENGINES / "facefusion"
PYTHON = DIR / ".venv/bin/python"
VIDEO_SUFFIXES = {".mp4", ".mov", ".m4v", ".webm", ".mkv"}
_PERCENT = re.compile(r"(\d{1,3})%\|")


def is_installed() -> bool:
    return PYTHON.exists() and (DIR / ".assets/models").is_dir()


def install(progress) -> None:
    steps = [
        ["git", "clone", "--depth", "1", "--branch", VERSION, "https://github.com/facefusion/facefusion.git", str(DIR)],
        ["uv", "venv", "--python", "3.13", str(DIR / ".venv")],
        ["uv", "pip", "install", "--python", str(PYTHON), "-r", str(DIR / "requirements.txt")],
        [str(PYTHON), "facefusion.py", "force-download", "--download-scope", "lite"],
    ]
    if DIR.exists():
        steps = steps[1:]
    for i, cmd in enumerate(steps):
        subprocess.run(cmd, cwd=DIR if DIR.exists() else config.ENGINES, check=True, capture_output=True)
        progress((i + 1) / len(steps))


class Engine:
    def run(self, job, model, progress):
        if not is_installed():
            raise RuntimeError("FaceFusion is not installed yet. Install it from the Models screen.")
        p = job.params
        source, target = config.UPLOADS / p["source"], config.UPLOADS / p["target"]
        is_video = target.suffix.lower() in VIDEO_SUFFIXES
        out = output_path(job, "mp4" if is_video else "png")
        processors = ["face_swapper"] + (["face_enhancer"] if p.get("enhance", True) else [])
        cmd = [
            str(PYTHON), "facefusion.py", "headless-run",
            "--source-paths", str(source),
            "--target-path", str(target),
            "--output-path", str(out),
            "--processors", *processors,
            "--face-swapper-model", config.settings()["face_swap_model"],
            "--execution-providers", config.settings()["face_swap_execution"], "cpu",
            "--output-video-quality", "90",
            "--log-level", "info",
        ]  # fmt: skip
        progress(0, "Swapping faces")
        log = config.LOGS / f"facefusion-{job.id}.log"
        with subprocess.Popen(cmd, cwd=DIR, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1) as proc, open(log, "w") as f:
            try:
                for line in _lines(proc.stdout):
                    f.write(line + "\n")
                    if m := _PERCENT.findall(line):
                        progress(int(m[-1]) / 100, "Processing frames" if is_video else "Swapping faces")
            except BaseException:  # cancelled or failed: never leave FaceFusion running
                proc.kill()
                raise
        if proc.returncode != 0 or not out.exists():
            raise RuntimeError(f"FaceFusion failed (exit {proc.returncode}). See {log}")
        return [out]

    def unload(self):
        pass


def _lines(stream):
    """tqdm redraws with \\r, not \\n: split on both so progress arrives while a step runs."""
    buf = ""
    while chunk := stream.read(256):
        buf += chunk
        *done, buf = re.split(r"[\r\n]", buf)
        yield from (d for d in done if d.strip())
    if buf.strip():
        yield buf
