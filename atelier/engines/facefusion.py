"""Face swap with FaceFusion (https://github.com/facefusion/facefusion, OpenRAIL-AS licence).

FaceFusion is not vendored. Its tagged source is downloaded into <home>/engines/facefusion with its own virtualenv and run
headless as a subprocess, so its dependencies never mix with ours. Its content filter stays on: Atelier
does not patch or bypass it.

Params: source (uploaded face image), target (uploaded image or video), enhance (bool, adds face_enhancer).
"""

import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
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


def _download_source() -> None:
    """FaceFusion's tagged source from GitHub, as a tarball: no git needed (DMG installs have none)."""
    url = f"https://github.com/facefusion/facefusion/archive/refs/tags/{VERSION}.tar.gz"
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "ff.tar.gz"
        with urllib.request.urlopen(url, timeout=60) as r, open(archive, "wb") as f:
            shutil.copyfileobj(r, f)
        with tarfile.open(archive) as t:
            t.extractall(Path(tmp) / "src", filter="data")
        (top,) = (Path(tmp) / "src").iterdir()
        shutil.move(str(top), DIR)


def install(progress) -> None:
    uv = config.uv()
    steps = [
        [uv, "venv", "--python", "3.13", str(DIR / ".venv")],
        [uv, "pip", "install", "--python", str(PYTHON), "-r", str(DIR / "requirements.txt")],
        [str(PYTHON), "facefusion.py", "force-download", "--download-scope", "lite"],
    ]
    if not DIR.exists():
        _download_source()
    for i, cmd in enumerate(steps):
        subprocess.run(cmd, cwd=DIR, check=True, capture_output=True)
        progress((i + 1) / len(steps))


class Engine:
    def run(self, job, model, progress):
        if not is_installed():
            raise RuntimeError("FaceFusion is not installed yet. Install it from the Models screen.")
        p = job.params
        if "_target" in p:  # an avatar's face lock (avatars.py; never from a client): absolute paths, written in place
            out = Path(p["_out"])
            swap([Path(x) for x in p["_sources"]], Path(p["_target"]), out, progress, enhance=p.get("enhance", True),
                 log=config.LOGS / f"facefusion-{out.stem}.log", stage=p.get("_stage") or "Locking the face", every_frame=True,
                 position=p.get("_position"))
            return [out]
        source, target = config.UPLOADS / p["source"], config.UPLOADS / p["target"]
        out = output_path(job, "mp4" if target.suffix.lower() in VIDEO_SUFFIXES else target.suffix.lstrip(".").lower())  # FaceFusion 3.9 keeps the target's format
        swap([source], target, out, progress, enhance=p.get("enhance", True), log=config.LOGS / f"facefusion-{job.id}.log")
        return [out]

    def unload(self):
        pass


def swap(sources: list[Path], target: Path, out: Path, progress, enhance: bool = True, log: Path | None = None, stage: str = "",
         execution: str | None = None, every_frame: bool = False, position: int | None = None) -> None:
    """Put the face of `sources` (several pictures of one person are averaged) onto `target`, written to `out`.
    progress(fraction, stage); raises when FaceFusion fails or finds nothing to do (no face, content filter).
    If a model fails to load on Core ML, runs once more on the CPU: FaceFusion 3.9 could not load hyperswap on Core ML
    for videos on 2026-12-04 (images were fine), while the CPU swapped 97 frames in 12 s.
    every_frame: swap the largest face in every frame. FaceFusion's default only swaps faces like the first frame's, and a
    generated face that drifted (an avatar video after she turned away and back) no longer matched and was left as is.
    position: swap only the face at this place in the first frame, largest first, and in a video the faces like it
    (several avatars in one picture: one pass per avatar)."""
    execution = execution or config.settings()["face_swap_execution"]
    is_video = target.suffix.lower() in VIDEO_SUFFIXES
    processors = ["face_swapper"] + (["face_enhancer"] if enhance else [])
    cmd = [
        str(PYTHON), "facefusion.py", "headless-run",
        "--source-paths", *map(str, sources),
        "--target-path", str(target),
        "--output-path", str(out),
        "--processors", *processors,
        "--face-swapper-model", config.settings()["face_swap_model"],
        "--execution-providers", *dict.fromkeys([execution, "cpu"]),
        *(["--face-selector-mode", "one"] if every_frame and position is None else []),
        *(["--face-selector-mode", "reference", "--face-selector-order", "large-small", "--reference-face-position", str(position),
           "--reference-frame-number", "0"] if position is not None else []),
        # a video's faces drift from the first frame (LTX-2.5: 0.91 -> 0.25 alike within 4 s); at FaceFusion's default 0.3
        # the drifted frames were left as they were, at 0.6 one person's pass changed the other person too (2026-12-05)
        *(["--reference-face-distance", "0.45"] if position is not None and is_video else []),
        "--output-video-quality", "90",
        "--log-level", "info",
    ]  # fmt: skip
    stage = stage or ("Processing frames" if is_video else "Swapping faces")
    progress(0, stage)
    log = log or config.LOGS / f"facefusion-{out.stem}.log"
    model_failed = False
    with subprocess.Popen(cmd, cwd=DIR, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1) as proc, open(log, "a" if execution == "cpu" else "w") as f:
        try:
            for line in _lines(proc.stdout):
                f.write(line + "\n")
                model_failed = model_failed or ("loading model" in line and line.rstrip().endswith("failed"))
                if m := _PERCENT.findall(line):
                    progress(int(m[-1]) / 100, stage)
        except BaseException:  # cancelled or failed: never leave FaceFusion running
            proc.kill()
            raise
    if proc.returncode != 0 and model_failed and execution != "cpu":
        return swap(sources, target, out, progress, enhance, log, stage, execution="cpu", every_frame=every_frame, position=position)
    if proc.returncode != 0 or not out.exists():
        raise RuntimeError(f"FaceFusion failed (exit {proc.returncode}). See {log}")


def _lines(stream):
    """tqdm redraws with \\r, not \\n: split on both so progress arrives while a step runs."""
    buf = ""
    while chunk := stream.read(256):
        buf += chunk
        *done, buf = re.split(r"[\r\n]", buf)
        yield from (d for d in done if d.strip())
    if buf.strip():
        yield buf
