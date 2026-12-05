"""Poster frames for video results: the first frame as a JPEG next to the video, so the Gallery and the phone show a
picture instead of a black tile, and the video's length. Made when a video job finishes, and on first request for
videos made before (GET /api/jobs/{id}/poster)."""

import uuid
from pathlib import Path

from . import config
from .crashlog import log

VIDEO = (".mp4", ".mov", ".webm", ".m4v", ".mkv")
SIZE = 768  # long side of the poster: a Gallery tile is ~200 px, a phone screen ~400 pt


def path_for(video: Path) -> Path:
    return video.with_name(f"{video.stem}.poster.jpg")


def make(video: Path) -> tuple[Path, float | None]:
    """Write the first frame of `video` as its poster (if missing) -> (poster path, length in seconds or None)."""
    import av  # PyAV, already used to encode the videos

    poster = path_for(video)
    with av.open(str(video)) as c:
        stream = c.streams.video[0]
        seconds = float(stream.duration * stream.time_base) if stream.duration else (c.duration / av.time_base if c.duration else None)
        if not poster.exists():
            img = next(c.decode(stream)).to_image().convert("RGB")
            img.thumbnail((SIZE, SIZE))
            tmp = poster.with_name(f".{uuid.uuid4().hex[:8]}.tmp.jpg")  # two requests at once never see half a file
            img.save(tmp, "JPEG", quality=85)
            tmp.replace(poster)
    return poster, round(seconds, 2) if seconds else None


def add(job) -> bool:
    """A finished job's video outputs get their posters; params.duration is the first video's length.
    Returns True when params changed. Never fails the job: a video PyAV cannot read keeps a plain tile."""
    changed = False
    for rel in job.outputs:
        if not rel.lower().endswith(VIDEO):
            continue
        try:
            _, seconds = make(config.OUTPUTS / rel)
        except Exception:
            log.warning("no poster for %s", rel, exc_info=True)
            continue
        if seconds and job.params.get("duration") is None:
            job.params["duration"], changed = seconds, True
    return changed


def remove(rel: str) -> None:
    path_for(config.OUTPUTS / rel).unlink(missing_ok=True)
