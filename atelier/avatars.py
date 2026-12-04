"""Avatars: a reusable fictional (or consenting) person, kept the same across images and videos.

An avatar is a folder `<data>/avatars/<id>/` with `avatar.json` and its reference pictures (ref-0.png front portrait,
ref-1.png three-quarter view, ref-2.png full body; or the owner's own photos). How it is used (docs/AVATARS.md):

  image job + params.avatar   Qwen-Image 2.1 edit with the references as images 1..n and the prompt as the scene,
                              then FaceFusion swaps the avatar's face in (the identity lock), then a face score
  video job + params.avatar   the same for a start frame (unless params.image is given), LTX-2.5 animates it,
                              FaceFusion locks every frame, then a face score
  kind "avatar" job           makes the references from a description: front portrait, then two views edited from it

Scores are cosine similarities of ArcFace embeddings (engines/face_embed.py, run in FaceFusion's environment) against
the avatar's mean embedding; the same person usually scores above 0.5, different people below 0.35.
No heavy imports here: engines run through the `step` callback the queue passes in.
"""

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

import numpy as np

from . import config, models
from .engines import facefusion, output_path

DIR = config.HOME / "avatars"
DIR.mkdir(exist_ok=True)
EMBED = Path(__file__).parent / "engines/face_embed.py"
MAX_REFS = 4  # the first anchors the edit; all of them feed the face lock and the likeness score
NAME = re.compile(r"[0-9a-f]{12}")
_lock = threading.Lock()

# The prompts measured in docs/AVATARS.md. {scene} is the user's prompt.
FRONT = ("Studio headshot photo of {desc}. Facing the camera, neutral expression, plain light grey background, soft even "
         "lighting, sharp focus on the face, plain black t-shirt.")
VIEWS = [
    "The same person from image 1, photographed from a three-quarter angle turned to the left, slight smile, same plain light "
    "grey background and lighting. Keep the face and identity exactly the same.",
    "The same person from image 1, full body photo standing relaxed, wearing jeans and the same black t-shirt, plain light "
    "grey studio background. Keep the face and identity exactly the same.",
]


def scene_prompt(scene: str) -> str:
    """Image 1 is the avatar's first reference. Only one: with three, Qwen-Image drew two or three copies of the person in
    most scenes (docs/AVATARS.md). Clothes and background are freed explicitly, or the reference's t-shirt comes along."""
    return (f"A photo of the person from image 1, {scene.strip().rstrip('.')}. Keep the face, identity and hair exactly the "
            "same as in image 1. Their clothing, pose and background follow this description, not image 1. One person. "
            "Realistic photograph.")


# --- the store --------------------------------------------------------------------------------------------------------


def _path(avatar_id: str) -> Path:
    if not NAME.fullmatch(avatar_id or ""):
        raise KeyError(avatar_id)
    return DIR / avatar_id


def get(avatar_id: str) -> dict:
    """The avatar's record; KeyError if there is none."""
    try:
        return json.loads((_path(avatar_id) / "avatar.json").read_text())
    except (OSError, ValueError):
        raise KeyError(avatar_id) from None


def listing() -> list[dict]:
    out = []
    for f in DIR.glob("*/avatar.json"):
        try:
            out.append(public(json.loads(f.read_text())))
        except ValueError:
            continue
    return sorted(out, key=lambda a: a["created"], reverse=True)


def public(a: dict) -> dict:
    """What clients see: no embedding (512 numbers), reference URLs instead of file names."""
    return {k: v for k, v in a.items() if k != "embedding"} | {
        "has_embedding": a.get("embedding") is not None,
        "checked": "thumb" in a,  # faces counted (avatars saved before 2026-12-05 are counted once, by check_old)
        "urls": [f"/avatars/{a['id']}/{r}" for r in a["refs"]],
        "face_url": f"/avatars/{a['id']}/{a['thumb']}" if a.get("thumb") else None,  # the face alone, for cards and pickers
        "files": [str(DIR / a["id"] / r) for r in a["refs"]],  # for agents on this Mac, like a job's "files"
    }


def _save(a: dict) -> dict:
    d = _path(a["id"])
    d.mkdir(exist_ok=True)
    tmp = d / "avatar.json.tmp"
    tmp.write_text(json.dumps(a, indent=1))
    tmp.replace(d / "avatar.json")
    return a


def create(name: str, description: str = "", photos: list[Path] = ()) -> dict:
    """A new avatar. With photos (already checked uploads) it is ready at once; with a description it waits for its
    "avatar" job to draw the references (state "creating"). ValueError if a photo does not show exactly one face."""
    found = one_face(photos) if photos else None  # before anything is saved
    a = {"id": uuid.uuid4().hex[:12], "name": name, "description": description, "created": time.time(),
         "refs": [], "state": "creating", "job": None, "embedding": None, "error": None, "thumb": None}
    _save(a)
    if photos:
        set_refs(a, photos, found)
    return get(a["id"])


def one_face(photos: list[Path]) -> list[dict] | None:
    """The face embeddings of photos given as an avatar, each checked to show exactly one face; ValueError says which
    one does not. An avatar is one person: a group photo would bring the whole group into every picture made with it.
    None without FaceFusion (nothing can be checked)."""
    found = embed(photos)
    if not found:
        return None
    for n, e in enumerate(found, 1):
        which = f"Photo {n}" if len(found) > 1 else "This photo"
        if e["faces"] > 1:
            raise ValueError(f"{which} shows {e['faces']} people. An avatar is one person: use a photo of just them.")
        if not e["faces"]:
            raise ValueError(f"No face found in {which.lower() if n == 1 and len(found) == 1 else which}. Use a photo where the face is clear.")
    return found


def set_refs(a: dict, photos: list[Path], found: list[dict] | None = None) -> dict:
    """Replace the references with these pictures (copied in, so deleting the uploads or results never breaks it).
    `found`: their embeddings, if already measured. Also cuts the face out of the first one for cards and pickers."""
    d = _path(a["id"])
    for old in a["refs"]:
        (d / old).unlink(missing_ok=True)
    a["refs"] = []
    for i, p in enumerate(photos[:MAX_REFS]):
        name = f"ref-{i}-{uuid.uuid4().hex[:6]}{p.suffix.lower()}"  # a new name each time: no stale picture in a cache
        shutil.copy(p, d / name)
        a["refs"].append(name)
    found = found or embed([d / r for r in a["refs"]])
    a["embedding"], a["state"], a["error"] = _mean([e["embedding"] for e in found if e["embedding"]]), "ready", None
    _thumb(a, d / a["refs"][0], found[0].get("box") if found else None)
    return _save(a)


def _thumb(a: dict, picture: Path, box: list | None) -> None:
    """face-*.jpg: a square around the face (twice its size), shown on the card and in the Avatar picker."""
    from PIL import Image, ImageOps

    d = _path(a["id"])
    if a.get("thumb"):
        (d / a["thumb"]).unlink(missing_ok=True)
    a["thumb"] = None
    if not box:
        return
    with Image.open(picture) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        cx, cy, side = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2, max(box[2] - box[0], box[3] - box[1]) * 2
        crop = im.crop((round(cx - side / 2), round(cy - side * 0.45), round(cx + side / 2), round(cy + side * 0.55)))
        a["thumb"] = f"face-{uuid.uuid4().hex[:6]}.jpg"
        crop.resize((320, 320)).save(d / a["thumb"], quality=90)


def check_old(a: dict) -> dict:
    """Avatars saved before faces were counted: count them once (and cut the face out), and flag a group photo."""
    if a["state"] != "ready" or not a["refs"] or "thumb" in a:
        return a
    found = embed([_path(a["id"]) / a["refs"][0]])
    _thumb(a, _path(a["id"]) / a["refs"][0], found[0].get("box") if found else None)
    if found and found[0]["faces"] > 1:
        a["error"] = (f"This photo shows {found[0]['faces']} people, so pictures made with it may show all of them. "
                      "Replace it with a photo of one person (Edit).")
    return _save(a)


def update(avatar_id: str, **changes) -> dict:
    with _lock:
        a = get(avatar_id)
        a.update({k: v for k, v in changes.items() if v is not None})
        return _save(a)


def delete(avatar_id: str) -> None:
    get(avatar_id)  # KeyError if unknown
    shutil.rmtree(_path(avatar_id), ignore_errors=True)


def refs(a: dict) -> list[Path]:
    return [_path(a["id"]) / r for r in a["refs"]]


# --- face embeddings ----------------------------------------------------------------------------------------------------


def embed(files: list[Path]) -> list[dict]:
    """ArcFace embeddings of the largest face in each picture or video (engines/face_embed.py), or [] without FaceFusion."""
    if not files or not facefusion.is_installed():
        return []
    run = subprocess.run([str(facefusion.PYTHON), str(EMBED), *map(str, files)], cwd=facefusion.DIR, capture_output=True,
                         text=True, timeout=600, env=os.environ | {"OMP_NUM_THREADS": "4"})
    if run.returncode:
        (config.LOGS / "face-embed.log").write_text(run.stdout + run.stderr)
        return []
    return [json.loads(line) for line in run.stdout.splitlines() if line.startswith("{")]


def embedding(files: list[Path]) -> list[float] | None:
    """The avatar's identity: the mean of its references' face embeddings (unit length), None if no face was found."""
    return _mean([e["embedding"] for e in embed(files) if e["embedding"]])


def _mean(found: list) -> list[float] | None:
    if not found:
        return None
    mean = np.mean(found, axis=0)
    return (mean / np.linalg.norm(mean)).round(5).tolist()


def scores(a: dict, files: list[Path]) -> list[float | None]:
    """Cosine similarity of each file's face to the avatar (a video: its sampled frames' mean), None without a face."""
    if not a.get("embedding"):
        return [None] * len(files)
    ref = np.array(a["embedding"])
    got = {e["path"]: e["embedding"] for e in embed(files)}
    return [None if got.get(str(f)) is None else round(float(np.dot(ref, got[str(f)])), 3) for f in files]


# --- jobs -----------------------------------------------------------------------------------------------------------------
# `step(engine, model_id, params, progress, outputs)` is the queue's way to run one engine for this job (memory check,
# engine thread, Cancel); it returns the engine's files. `progress(frac, stage)` raises Cancelled.


def _lock_faces(a: dict, files: list[Path], step, progress, start: float, span: float, enhance: bool, notes: list) -> list[Path]:
    """The identity lock: FaceFusion puts the avatar's face (all its references) onto each file, in place. A queue step
    like any engine, so memory is checked before it runs."""
    for i, f in enumerate(files):
        raw = f.with_name(f"{f.stem}.raw{f.suffix}")
        f.replace(raw)
        try:
            step("facefusion", "facefusion", {"_sources": [str(r) for r in refs(a)], "_target": str(raw), "_out": str(f), "enhance": enhance},
                 lambda frac, stage, i=i: progress(start + span * (i + frac) / len(files), stage), outputs=[])
        except Exception as e:  # not Cancelled: a lock that fails keeps the result as generated, and says so
            f.unlink(missing_ok=True)
            notes.append(f"Face lock skipped: {e}")
        finally:
            if not f.exists():  # no face found, the content filter, or cancelled: keep the picture as generated
                raw.replace(f)
            raw.unlink(missing_ok=True)
    return files


def _image_params(a: dict, p: dict, width: int, height: int, count: int) -> dict:
    params = {"prompt": scene_prompt(p["prompt"]), "_refs": [str(refs(a)[0])], "width": width,
              "height": height, "count": count, "seed": p.get("seed"), "steps": p.get("steps"), "negative_prompt": p.get("negative_prompt")}
    return {k: v for k, v in params.items() if v not in (None, "")}


def run(job, step, progress) -> list[Path]:
    """Runs an avatar job: kind "avatar" (make the references) or an image/video job with params.avatar."""
    if job.kind == "avatar":
        return _create(job, step, progress)
    a = get(job.params["avatar"])
    lock = job.params.get("face_lock", True) and facefusion.is_installed()
    notes: list[str] = []
    if job.kind == "image":
        p = job.params
        params = _image_params(a, p, _grid32(p.get("width", 1024)), _grid32(p.get("height", 1024)), max(1, min(8, int(p.get("count", 1)))))
        files = step("mlx_image", job.model, params,
                     lambda f, s: progress(f * (0.85 if lock else 0.97), s), outputs=[])
        if lock:
            _lock_faces(a, files, step, progress, 0.85, 0.12, enhance=True, notes=notes)
        job.outputs[:] = [str(f.relative_to(config.OUTPUTS)) for f in files]
    else:  # video
        p = job.params
        given = bool(p.get("image"))
        if not given:  # a start frame of the avatar in the scene, at the video's shape
            frame = step("mlx_image", start_model(p), _image_params(a, p, _grid32(p["width"]), _grid32(p["height"]), 1),
                         lambda f, s: progress(f * 0.3, f"Start frame · {s}"), outputs=[])[0]
            if lock:
                _lock_faces(a, [frame], step, progress, 0.3, 0.03, enhance=True, notes=notes)
            name = f"{uuid.uuid4().hex[:12]}.png"
            frame.replace(config.UPLOADS / name)
            p["image"] = name  # Reuse and the gallery show the start frame; it is an ordinary upload now
        before = 0 if given else 0.33
        files = step("ltx_video", job.model, {k: v for k, v in p.items() if k != "avatar"},
                     lambda f, s: progress(before + f * (0.87 - before if lock else 0.97 - before), s), outputs=[])
        if lock:
            _lock_faces(a, files, step, progress, 0.87, 0.1, enhance=False, notes=notes)
    progress(0.98, "Measuring the likeness")
    job.params["identity"] = scores(a, files)
    if notes:
        job.params["face_lock_note"] = notes[0]
    return files


def _create(job, step, progress) -> list[Path]:
    """The references from a description: a front portrait, then a three-quarter view and a full body edited from it."""
    a, p = get(job.params["avatar"]), job.params
    seed = p.get("seed")
    try:
        front = step("mlx_image", job.model, {"prompt": FRONT.format(desc=p["description"].strip().rstrip(".")), "_refs": [],
                                               "width": 896, "height": 1152, "count": 1, "seed": seed},
                     lambda f, s: progress(f / 3, f"Portrait · {s}"), outputs=job.outputs)
        files = list(front)
        for i, view in enumerate(VIEWS):
            files += step("mlx_image", job.model, {"prompt": view, "_refs": [str(front[0])], "width": 896, "height": 1152,
                                                    "count": 1, "seed": None if seed is None else seed + i + 1, "_index": i + 1},
                          lambda f, s, i=i: progress((i + 1 + f) / 3, f"{('Side view', 'Full body')[i]} · {s}"), outputs=job.outputs)
        progress(0.99, "Measuring the face")
        set_refs(a, files)
        a = get(a["id"])
        if a["embedding"] is None and facefusion.is_installed():
            update(a["id"], error="No clear face was found in the portrait. Try again or describe the face in more detail.")
    except BaseException as e:
        update(a["id"], state="error", error=str(e) if not isinstance(e, Exception) or str(e) else type(e).__name__)
        raise
    return files


def start_model(p: dict) -> str:
    """The image model that draws a video's start frame: the one asked for, else the best one installed."""
    for m in (p.get("image_model"), "qwen-image-2.1", "qwen-image-2.1-turbo"):
        if m in models.BY_ID and models.BY_ID[m].kind == "image" and models.is_installed(models.BY_ID[m]):
            return m
    raise RuntimeError("An avatar video needs Qwen-Image 2.1 for its start frame. Install it from the Models screen.")


def _grid32(px) -> int:
    """Qwen-Image 2.1's edit pipeline needs sides in multiples of 32 (256..2048)."""
    return max(256, min(2048, round(int(px) / 32) * 32))
