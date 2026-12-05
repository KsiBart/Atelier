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
import random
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
MAX_REFS = 4  # each picture is drawn from one of them in turn (portraits only); all feed the face lock and the likeness
PORTRAIT = 0.15  # a reference is drawn from when its face is at least this share of its height (not a full-body shot)
NAME = re.compile(r"[0-9a-f]{12}")
_lock = threading.RLock()  # re-entrant: a PATCH holds it across update() and set_refs()

# The prompts measured in docs/AVATARS.md. {scene} is the user's prompt.
FRONT = ("Studio headshot photo of {desc}. Facing the camera, neutral expression, plain light grey background, soft even "
         "lighting, sharp focus on the face, plain black t-shirt.")
VIEWS = [
    "The same person from image 1, photographed from a three-quarter angle turned to the left, slight smile, same plain light "
    "grey background and lighting. Keep the face and identity exactly the same.",
    "The same person from image 1, full body photo standing relaxed, wearing jeans and the same black t-shirt, plain light "
    "grey studio background. Keep the face and identity exactly the same.",
]


# Unless the prompt says otherwise, each picture gets its own expression and head angle: told to keep the face
# "exactly" as in the reference, Qwen-Image copied its expression and angle into every scene (2026-12-05).
EXPRESSIONS = ["a serious look, mouth closed", "laughing out loud, mouth open", "surprised, eyebrows raised, mouth slightly open",
               "a thoughtful look, eyes looking down", "talking, mid-sentence", "eyes closed, relaxed",
               "focused, slight frown"]  # distinct on purpose: four kinds of smile all came out as her photo's smile
ANGLES = ["face in profile", "three-quarter view, face turned away to the side", "looking back over the shoulder",
          "looking up and away from the camera", "head tilted to one side"]  # no "calm" or "at the camera": that is the default look
SAYS_EXPRESSION = re.compile(r"smil|laugh|grin|frown|cry|tear|sad|angry|anger|serious|neutral|surpris|expression|scream|shout|"
                             r"pout|wink|happy|upset|calm|scared|afraid|shock|bored|tired|sleep|yawn|kiss", re.I)
SAYS_ANGLE = re.compile(r"look|facing|profile|turn|behind|side view|three-quarter|tilt|gaz|glanc|over (?:his|her|their) shoulder", re.I)
# Vary hairstyle (an option): the style changes, the colour stays (it is part of who they are).
HAIRSTYLES = ["hair tied back in a high ponytail", "hair up in a bun on top of the head", "hair in a single braid",
              "hair slicked back, wet look", "hair loose and windswept", "hair half up, half down"]


def vary(scene: str, job_seed: int, index: int = 0, expression: bool | None = None, hair: bool = False) -> str:
    """The scene for picture `index` of a job, plus an expression, head angle and (hair) hairstyle. The lists are
    shuffled once per job, so its pictures never repeat one while the list lasts. expression None: added only where the
    scene names none. True (the Vary expression switch): the first picture keeps what the scene names; the later ones
    drop the scene's phrases that name one and get their own (said "instead of" both lost to a helper's "calm
    expression, looking toward the camera", 2026-12-05). False: none added."""
    rng = random.Random(job_seed)
    pools = [rng.sample(p, len(p)) for p in (EXPRESSIONS, ANGLES, HAIRSTYLES)]
    pick = [p[index % len(p)] for p in pools]
    parts = [x.strip() for x in scene.strip().rstrip(".").split(",")]
    add = []
    for says, chosen, label in ((SAYS_EXPRESSION, pick[0], "Expression"), (SAYS_ANGLE, pick[1], "Pose")):
        named = any(says.search(x) for x in parts)
        if expression is False or (named and (expression is None or index == 0)):
            continue
        parts = parts[:1] + [x for x in parts[1:] if not says.search(x)]  # the first phrase is the scene itself: kept
        add.append(f"{label}: {chosen}" + (f", instead of the {label.lower()} described above" if says.search(parts[0]) else ""))
    if hair:
        add.append(f"Hairstyle: {pick[2]}, same hair colour")
    return ". ".join([", ".join(parts), *add])


def scene_prompt(scene: str, hair: bool = False) -> str:
    """Image 1 is one of the avatar's references. Only one: with three, Qwen-Image drew two or three copies of the person
    in most scenes (docs/AVATARS.md). Expression, angle, clothes and background are freed explicitly, or they come along."""
    return (f"A photo of the person from image 1, {scene.strip().rstrip('.')}. The expression and head angle are new, not "
            "the ones in image 1. Keep the identity from image 1: face shape, features, skin and "
            f"{'hair colour, with the hairstyle described' if hair else 'hair'}. Their pose, clothing "
            "and background follow this description, not image 1. Unless the description names clothing, plain everyday clothes, not those in image 1. No hat or other "
            "headwear unless the description names one. One person. Realistic photograph.")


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


def sources(a: dict) -> list[dict]:
    """A photo avatar's photos: [{"url", "person": True when the avatar's person is in it}], in the order they were
    given. Avatars made before every photo was kept list only the ones the person is in."""
    if a.get("source") != "photos" or not a.get("person"):
        return []
    has = {f["photo"] for f in a["person"]["faces"]}
    names = a.get("sources") or sorted(has)
    return [{"url": f"/avatars/{a['id']}/sources/{n}", "person": n in has} for n in names]


def public(a: dict) -> dict:
    """What clients see: no embedding (512 numbers), reference URLs instead of file names."""
    return {k: v for k, v in a.items() if k not in ("embedding", "person", "sources")} | {
        "sources": sources(a),
        "has_embedding": a.get("embedding") is not None,
        "checked": "thumb" in a,  # faces counted (avatars saved before 2026-12-05 are counted once, by check_old)
        "urls": [f"/avatars/{a['id']}/{r}" for r in a["refs"]],
        "face_url": f"/avatars/{a['id']}/{a['thumb']}" if a.get("thumb") else None,  # the face alone, for cards and pickers
        "files": [str(DIR / a["id"] / r) for r in a["refs"]],  # for agents on this Mac, like a job's "files"
    }


def _save(a: dict) -> dict:
    d = _path(a["id"])
    d.mkdir(exist_ok=True)
    tmp = d / f"avatar.json.{uuid.uuid4().hex[:8]}.tmp"  # one per save: parallel saves never rename each other's file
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


PICTURE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".heic", ".heif", ".avif", ".gif", ".bmp", ".tif", ".tiff"}


def set_refs(a: dict, photos: list[Path], found: list[dict] | None = None) -> dict:
    """Replace the references with these pictures (copied in, so deleting the uploads or results never breaks it).
    `found`: their embeddings, if already measured. Also cuts the face out of the first one for cards and pickers."""
    d = _path(a["id"])
    for old in a["refs"]:
        (d / old).unlink(missing_ok=True)
    a["refs"] = []
    for i, p in enumerate(photos[:MAX_REFS]):
        ext = p.suffix.lower() if p.suffix.lower() in PICTURE_EXTS else ".png"  # an upload's '.html' must not be served as a page
        name = f"ref-{i}-{uuid.uuid4().hex[:6]}{ext}"  # a new name each time: no stale picture in a cache
        shutil.copy(p, d / name)
        a["refs"].append(name)
    found = found or embed([d / r for r in a["refs"]])
    a["embedding"], a["state"], a["error"] = _mean([e["embedding"] for e in found if e["embedding"]]), "ready", None
    a["portraits"] = _portraits([d / r for r in a["refs"]], found)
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
    try:
        with Image.open(picture) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            cx, cy, side = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2, max(box[2] - box[0], box[3] - box[1]) * 2
            crop = im.crop((round(cx - side / 2), round(cy - side * 0.45), round(cx + side / 2), round(cy + side * 0.55)))
    except OSError:  # unreadable: the card shows the picture itself
        return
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


def portraits(a: dict) -> list[int]:
    """Which references pictures are drawn from: those whose face is big enough (not a full-body shot); always the first.
    Measured once (avatars saved before this have none yet) and kept in avatar.json."""
    if "portraits" not in a:
        a["portraits"] = _portraits(refs(a), embed(refs(a)))
        _save(a)
    return [i for i in a["portraits"] if i < len(a["refs"])] or [0]


def _portraits(files: list[Path], found: list[dict]) -> list[int]:
    from PIL import Image

    keep = [0]
    for i, (f, e) in enumerate(zip(files, found)):
        if i and e.get("faces") == 1 and e.get("box"):
            try:
                with Image.open(f) as im:
                    if (e["box"][3] - e["box"][1]) / im.height >= PORTRAIT:
                        keep.append(i)
            except OSError:  # not readable: not drawn from
                pass
    return keep


# --- face embeddings ----------------------------------------------------------------------------------------------------


def embed(files: list[Path], every_face: bool = False) -> list[dict]:
    """ArcFace embeddings of the largest face in each picture or video (engines/face_embed.py), or [] without FaceFusion.
    every_face: also "all" (every face, largest first, with its box) / "frames_all" for videos."""
    if not files or not facefusion.is_installed():
        return []
    try:
        run = subprocess.run([str(facefusion.PYTHON), str(EMBED), *(["--all"] if every_face else []), *map(str, files)], cwd=facefusion.DIR,
                             capture_output=True, text=True, timeout=600, env=os.environ | {"OMP_NUM_THREADS": "4"})
    except subprocess.TimeoutExpired as e:  # run() has killed it: nothing measured, like a failed run
        (config.LOGS / "face-embed.log").write_text(f"timed out after {e.timeout} s\n{e.stdout or ''}{e.stderr or ''}")
        return []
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


MAX_TEAM = 3  # avatars in one picture or video (docs/AVATARS.md: measured with 2 and 3)


def team(p: dict) -> list[str]:
    """The avatar ids of a job: params.avatars (several), or params.avatar (one, as before)."""
    return list(p.get("avatars") or ([p["avatar"]] if p.get("avatar") else []))


def group_prompt(names: list[str], scene: str, photo: bool = False) -> str:
    """Several avatars: each front portrait is one image, named in the prompt. With a photo to edit (photo=True) the
    photo is image 1 and the avatars come after it; the prompt is the instruction."""
    first = 2 if photo else 1
    which = ", ".join(f"image {first + i} is {n}" for i, n in enumerate(names))
    who = names[0] if len(names) == 1 else ", ".join(names[:-1]) + f" and {names[-1]}"
    keep = (f"Keep each person's identity from their own image: face shape, features, skin and hair; their expressions "
            f"and head angles follow the scene, not the images. Exactly {len(names)} "
            f"{'person' if len(names) == 1 else 'people'} from the images.")
    if photo:
        return (f"{which[0].upper()}{which[1:]}. In image 1: {scene.strip().rstrip('.')}. Put {who} into image 1 as described; "
                f"keep image 1's place, people, light and camera. {keep} Realistic photograph.")
    return (f"{which[0].upper()}{which[1:]}. A photo of {who}, {scene.strip().rstrip('.')}. {keep} Their clothing, pose and "
            "background follow this description, not the images; unless it names clothing, plain everyday clothes, not "
            "those in the images. No hats or other headwear unless the description names them. Realistic photograph.")


def _image_params(team_: list[dict], p: dict, width: int, height: int, seed: int, photo: Path | None = None, index: int = 0) -> dict:
    """One picture: each avatar drawn from one of its portraits, taken in turn by seed, so every photo given counts."""
    pick = [refs(a)[portraits(a)[seed % len(portraits(a))]] for a in team_]
    if len(team_) == 1 and photo is None:  # one avatar: the prompt measured in docs/AVATARS.md
        hair = bool(p.get("vary_hair"))
        prompt, refs_ = scene_prompt(vary(p["prompt"], seed - index, index, p.get("vary_expression"), hair), hair), pick
    else:
        prompt = group_prompt([a["name"] for a in team_], p["prompt"], photo=photo is not None)
        refs_ = ([photo] if photo else []) + pick
    params = {"prompt": prompt, "_refs": [str(r) for r in refs_], "width": width, "height": height, "count": 1,
              "seed": seed, "steps": p.get("steps"), "negative_prompt": p.get("negative_prompt")}
    return {k: v for k, v in params.items() if v not in (None, "")}


def pair(faces: list[list[float]], team_: list[dict]) -> dict[str, int]:
    """Which face is which avatar: the pairing with the best total likeness (at most 3 avatars: every order is tried).
    Avatar id -> index into faces; an avatar whose best face is plainly someone else (< 0.25) is left out."""
    from itertools import permutations

    ids = [a["id"] for a in team_ if a.get("embedding")]
    emb = {a["id"]: np.array(a["embedding"]) for a in team_ if a.get("embedding")}
    best, pick = -1.0, ()
    for perm in permutations(range(len(faces)), min(len(ids), len(faces))):
        total = sum(float(np.dot(emb[i], faces[j])) for i, j in zip(ids, perm))
        if total > best:
            best, pick = total, perm
    return {i: j for i, j in zip(ids, pick) if float(np.dot(emb[i], faces[j])) >= 0.25}


def _lock_one(team_: list[dict], f: Path, step, progress, enhance: bool, notes: list, video: bool, per_face: bool) -> None:
    """Lock the face(s) in one file, in place. One avatar in a picture of its own: FaceFusion on the largest face (every
    frame of a video). Several, or a photo with other people in it: one pass per avatar on the face paired with it.
    A picture's face that already looks like its avatar (LOCK_BELOW) is left as drawn: the swap made such faces slightly
    less alike (0.86 -> 0.85, 2026-12-05) while it lifted weak, small ones (0.66 -> 0.73). Videos drift: always locked."""
    raw = f.with_name(f"{f.stem}.raw{f.suffix}")
    f.replace(raw)
    alike = False  # the face already looks like the avatar: kept as drawn on purpose, not a failed lock
    said = len(notes)
    try:
        good = set() if video else _good_faces(team_, raw)
        if not per_face and team_[0]["id"] in good:
            alike = True
            return
        if not per_face:
            step("facefusion", "facefusion", {"_sources": [str(r) for r in refs(team_[0])], "_target": str(raw), "_out": str(f), "enhance": enhance},
                 progress, outputs=[])
            return
        work = raw
        for k, a in enumerate(team_):
            found = embed([work], every_face=True)
            faces = (found[0].get("first_all") if video else found[0].get("all")) if found else []
            if a["id"] in good:
                continue
            at = pair([x["embedding"] for x in faces], team_).get(a["id"])
            if at is None:
                notes.append(f"Face not locked · {a['name']} was not found in the picture")
                continue
            out = f.with_name(f"{f.stem}.lock{k}{f.suffix}")
            step("facefusion", "facefusion", {"_sources": [str(r) for r in refs(a)], "_target": str(work), "_out": str(out),
                                              "enhance": enhance, "_position": at, "_stage": f"Locking {a['name']}'s face"},
                 lambda frac, stage, k=k: progress((k + frac) / len(team_), stage), outputs=[])
            if work != raw:
                work.unlink(missing_ok=True)
            work = out
        if work != raw:
            work.replace(f)
    except Exception as e:  # not Cancelled: a lock that fails keeps the result as generated, and says so
        f.unlink(missing_ok=True)
        notes.append(f"Face not locked · {facefusion.lock_reason(e)}")
    finally:
        for left in f.parent.glob(f"{f.stem}.lock*{f.suffix}"):
            left.unlink(missing_ok=True)
        if not f.exists():  # no face found, the content filter, or cancelled: keep the picture as generated
            raw.replace(f)
            if not alike and len(notes) == said:  # FaceFusion wrote nothing and said nothing: still say so
                notes.append("Face not locked · FaceFusion stopped before it finished")
        raw.unlink(missing_ok=True)


LOCK_BELOW = 0.75  # a picture's face at least this like its avatar is not swapped


def _good_faces(team_: list[dict], picture: Path) -> set[str]:
    """The avatars whose face in the picture is already at least LOCK_BELOW alike."""
    found = embed([picture], every_face=True)
    faces = [x["embedding"] for x in (found[0].get("all") or [])] if found else []
    by_id = {a["id"]: a for a in team_}
    return {i for i, j in pair(faces, team_).items() if float(np.dot(by_id[i]["embedding"], faces[j])) >= LOCK_BELOW}


def _lock_faces(team_: list[dict], files: list[Path], step, progress, start: float, span: float, enhance: bool, notes: list,
                video: bool = False, per_face: bool = False, per: list | None = None) -> list[Path]:
    """The identity lock on each file (queue steps like any engine, so memory is checked before each). per_face: lock
    each avatar on its own face only (several avatars, or a photo that may show other people). per: gets each file's
    first note, or None when it was locked (or already alike)."""
    per = [] if per is None else per
    per_face = per_face or len(team_) > 1
    for i, f in enumerate(files):
        said = len(notes)
        _lock_one(team_, f, step, lambda frac, stage, i=i: progress(start + span * (i + frac) / len(files), stage), enhance, notes, video, per_face)
        per.append(notes[said] if len(notes) > said else None)
    return files


def run(job, step, progress) -> list[Path]:
    """Runs an avatar job: kind "avatar" (make the references) or an image/video job with params.avatar(s)."""
    if job.kind == "avatar":
        return _create(job, step, progress)
    p = job.params
    team_ = [get(i) for i in team(p)]
    lock = p.get("face_lock", True) and config.FEATURES.get("face_lock") and facefusion.is_installed()
    p["face_lock"] = bool(lock)  # what ran, not what was asked: the iPhone shows "face locked" from it
    p.pop("face_lock_note", None), p.pop("face_lock_notes", None)  # a retried job's old notes are not this run's
    notes: list[str] = []
    per: list[str | None] = []  # each output's note ("Face not locked · <reason>") or None, by index
    if job.kind == "image":
        photo = config.UPLOADS / p["edit_image"] if p.get("edit_image") else None
        if photo is not None:  # photo edit with avatars: the photo's own shape at about 1 MP
            from PIL import Image, ImageOps

            from .engines import fit

            with Image.open(photo) as im:
                w, h = ImageOps.exif_transpose(im).size
            p["width"], p["height"] = (_grid32(x) for x in fit(w / h, 1024 * 1024, "mlx_image"))
        count, files = max(1, min(8, int(p.get("count", 1)))), []
        seed = p["seed"] = int(p["seed"]) if p.get("seed") not in (None, "", -1) else random.randrange(2**31)
        for i in range(count):  # one step per picture: each its own reference, expression and angle (the model stays loaded)
            params = _image_params(team_, p, _grid32(p.get("width", 1024)), _grid32(p.get("height", 1024)), seed + i, photo, i)
            files += step("mlx_image", job.model, params | {"_index": i},
                          lambda f, s, i=i: progress((i + f) / count * (0.85 if lock else 0.97), s), outputs=[])
        if lock:  # a photo may show other people: then only the avatars' own faces are locked
            _lock_faces(team_, files, step, progress, 0.85, 0.12, enhance=True, notes=notes, per_face=photo is not None, per=per)
        job.outputs[:] = [str(f.relative_to(config.OUTPUTS)) for f in files]
    else:  # video
        given = bool(p.get("image"))
        if not given:  # a start frame of the avatar(s) in the scene, at the video's shape
            seed = int(p["seed"]) if p.get("seed") not in (None, "", -1) else random.randrange(2**31)
            d = models.BY_ID[job.model].defaults  # no size sent: the video model's own, as ltx_video does
            frame = step("mlx_image", start_model(p), _image_params(team_, p, _grid32(p.get("width", d["width"])), _grid32(p.get("height", d["height"])), seed),
                         lambda f, s: progress(f * 0.3, f"Start frame · {s}"), outputs=[])[0]
            if lock:
                _lock_faces(team_, [frame], step, progress, 0.3, 0.03, enhance=True, notes=notes, per=per)
            name = f"{uuid.uuid4().hex[:12]}.png"
            frame.replace(config.UPLOADS / name)
            p["image"] = name  # Reuse and the gallery show the start frame; it is an ordinary upload now
            p["start_drawn"] = True  # drawn here, not given: the face lock's Try again draws a new one
        before = 0 if given else 0.33
        files = step("ltx_video", job.model, {k: v for k, v in p.items() if k not in ("avatar", "avatars", "start_drawn")},
                     lambda f, s: progress(before + f * (0.87 - before if lock else 0.97 - before), s), outputs=[])
        if lock:
            clip: list[str | None] = []
            _lock_faces(team_, files, step, progress, 0.87, 0.1, enhance=False, notes=notes, video=True, per=clip)
            per = [(per[0] if per else None) or clip[0]]  # one clip: its start frame's note, else its own
    progress(0.98, "Measuring the likeness")
    p["identity"] = scores(team_[0], files) if len(team_) == 1 and not p.get("edit_image") else team_scores(team_, files)
    if notes:
        p["face_lock_note"] = notes[0]  # the first, as before (the iPhone reads it)
        p["face_lock_notes"] = per if len(per) == len(files) else [notes[0]] * len(files)
    return files


def team_scores(team_: list[dict], files: list[Path]) -> list[dict]:
    """Several avatars: per file, each avatar's likeness on the face paired with it ({avatar id: score or None}).
    A video: the mean over its sampled frames that show the face."""
    out = []
    for e in embed(files, every_face=True) if files else []:
        frames = e.get("frames_all") if "frames_all" in e else [e.get("all") or []]
        got: dict[str, list[float]] = {a["id"]: [] for a in team_}
        for faces in frames:
            for i, j in pair([x["embedding"] for x in faces], team_).items():
                got[i].append(float(np.dot(next(a for a in team_ if a["id"] == i)["embedding"], faces[j]["embedding"])))
        out.append({i: (round(float(np.mean(v)), 3) if v else None) for i, v in got.items()})
    return out or [{a["id"]: None for a in team_} for _ in files]


def _create(job, step, progress) -> list[Path]:
    """The references. From a description: a front portrait, then a three-quarter view and a full body edited from it.
    From photos: the chosen person's head cut out of each photo (redrawing it lost the likeness: 0.88 -> 0.66 in scenes,
    docs/AVATARS.md); it ends as a draft to accept."""
    a, p = get(job.params["avatar"]), job.params
    seed = p.get("seed")
    photo = a.get("source") == "photos"
    try:
        if photo:
            files = _heads(a, job, step, progress)
            names = a.get("sources") or sorted({f["photo"] for f in a["person"]["faces"]})
            order = sorted(a["person"]["faces"], key=lambda f: -_area(f["box"]))[:MAX_REFS]  # as _heads cut them out
            ref_sources = [names.index(f["photo"]) for f in order]
        else:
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
        if photo:  # its identity stays the person in the photos; each drawn picture is measured against it
            a["embedding"] = a["person"]["embedding"]
            a["ref_sources"] = ref_sources  # cut-out k came from photo ref_sources[k] (an index into sources)
            a["likeness"] = scores(a, refs(a))
            low = [x for x in a["likeness"] if x is not None and x < WEAK]
            a["state"], a["error"] = "draft", (f"The drawn pictures look only partly like the person ({min(low):.2f}). "
                                               "Try again, or use a clearer photo." if low else None)
            _save(a)
        elif a["embedding"] is None and facefusion.is_installed():
            update(a["id"], error="No clear face was found in the portrait. Try again or describe the face in more detail.")
    except BaseException as e:
        update(a["id"], state="error", error=str(e) if not isinstance(e, Exception) or str(e) else type(e).__name__)
        raise
    return files


# --- avatars from photos with several people -------------------------------------------------------------------------
# detect() finds every face in 1-4 photos and groups the same person across them; the owner picks one; from_person()
# makes a draft avatar from that person alone: their best photo is cropped around them, the background is removed
# (BiRefNet, when installed), and the avatar's portrait and views are drawn from that cut-out (an "avatar" job).
# The owner sees the drawn pictures with their likeness and accepts them (state "draft" -> "ready") or tries again.

GREY = (214, 214, 214)  # the plain background a cut-out head sits on
SAME = 0.5  # faces at least this alike are one person (same person 0.66-0.93, different people 0.16-0.22 measured)
WEAK = 0.6  # a drawn picture below this is flagged on the draft
MIN_FACE = 40  # px: smaller faces (people far in the background) are not offered
_DETECTED: dict[str, dict] = {}  # detection id -> {"at", "photos", "people"}; kept an hour


def detect(photos: list[Path]) -> dict:
    """Every person in the photos -> {"detection", "people": [{"id", "face" (an upload: their face), "photos" (in how
    many), "in" (which photos: indexes, so each photo can be labelled with who is in it)}]}, most often seen first. ValueError without FaceFusion or without any face."""
    found = embed(photos, every_face=True)
    if not found:
        raise ValueError("Finding the people needs FaceFusion. Install it from the Models screen.")
    people: list[dict] = []
    for n, e in enumerate(found):
        for f in e.get("all") or []:
            if min(f["box"][2] - f["box"][0], f["box"][3] - f["box"][1]) < MIN_FACE:
                continue
            v = np.array(f["embedding"])
            best = max((p for p in people if n not in {x["photo"] for x in p["faces"]}),
                       key=lambda p: float(v @ p["mean"]), default=None)  # one person appears once per photo
            if best is not None and float(v @ best["mean"]) >= SAME:
                best["faces"].append({"photo": n, "box": f["box"], "embedding": f["embedding"]})
                m = np.mean([x["embedding"] for x in best["faces"]], axis=0)
                best["mean"] = m / np.linalg.norm(m)
            else:
                people.append({"faces": [{"photo": n, "box": f["box"], "embedding": f["embedding"]}], "mean": v})
    if not people:
        raise ValueError("No face found in these photos. Use photos where the face is clear.")
    people.sort(key=lambda p: (-len(p["faces"]), -max(_area(x["box"]) for x in p["faces"])))
    for i, p in enumerate(people):
        p["id"] = f"p{i}"
        face = max(p["faces"], key=lambda x: _area(x["box"]))
        p["face"] = _face_upload(photos[face["photo"]], face["box"])
    token = uuid.uuid4().hex[:12]
    now = time.time()
    for old in [k for k, v in _DETECTED.items() if now - v["at"] > 3600]:
        del _DETECTED[old]
    _DETECTED[token] = {"at": now, "photos": list(photos), "people": people}
    return {"detection": token, "people": [{"id": p["id"], "face": p["face"], "file": str(config.UPLOADS / p["face"]), "photos": len(p["faces"]),
                                            "in": sorted(f["photo"] for f in p["faces"])} for p in people]}


def from_person(name: str, detection: str, person: str) -> dict:
    """A draft avatar of one detected person (state "creating" until its job has drawn it). KeyError if the detection
    expired (an hour, or a restart) or the person is unknown."""
    d = _DETECTED[detection]
    p = next((x for x in d["people"] if x["id"] == person), None)
    if p is None:
        raise KeyError(person)
    a = {"id": uuid.uuid4().hex[:12], "name": name, "description": "", "created": time.time(), "refs": [], "state": "creating",
         "job": None, "embedding": None, "error": None, "thumb": None, "source": "photos"}
    src = _path(a["id"]) / "sources"
    src.mkdir(parents=True)
    # every photo given, in the order given, so the avatar can show which ones the person is in ("Photo 1 · someone else")
    names = {n: f"photo-{n}{photo.suffix.lower()}" for n, photo in enumerate(d["photos"])}
    for n, photo in enumerate(d["photos"]):
        shutil.copy(photo, src / names[n])
    a["sources"] = [names[n] for n in range(len(d["photos"]))]
    a["person_n"] = d["people"].index(p) + 1  # "Person 2", as the New avatar sheet called them
    m = np.mean([f["embedding"] for f in p["faces"]], axis=0)
    a["person"] = {"faces": [{"photo": names[f["photo"]], "box": f["box"]} for f in p["faces"]],
                   "embedding": (m / np.linalg.norm(m)).round(5).tolist()}
    return _save(a)


def add_photos(avatar_id: str, photos: list[Path]) -> dict:
    """More photos of a photo avatar's person (A3 "Add photos of Rafael"): each is kept; the face in it most like the
    person (at least SAME) joins their faces, so the next cut-out has more heads. ValueError when none shows them or the
    person would be in more than MAX_REFS photos (photos of someone else do not count). The caller draws it again."""
    with _lock:
        a = get(avatar_id)
        if a.get("source") != "photos" or not a.get("person"):
            raise ValueError("only an avatar made from photos takes more photos")
        names = a.get("sources") or sorted({f["photo"] for f in a["person"]["faces"]})
        held = len({f["photo"] for f in a["person"]["faces"]})
        if held + len(photos) > MAX_REFS:
            raise ValueError(f"{MAX_REFS} photos of {a['name']} at most: {held} already show them")
        found = embed(photos, every_face=True)
        if not found:
            raise ValueError("Adding photos needs FaceFusion. Install it from the Models screen.")
        me, faces, added = np.array(a["person"]["embedding"]), list(a["person"]["faces"]), []
        for photo, e in zip(photos, found):
            best = max(e.get("all") or [], key=lambda f: float(np.dot(me, f["embedding"])), default=None)
            name = f"photo-{len(names) + len(added)}{photo.suffix.lower()}"
            shutil.copy(photo, _path(avatar_id) / "sources" / name)
            added.append(name)
            if best is not None and float(np.dot(me, best["embedding"])) >= SAME:
                faces.append({"photo": name, "box": best["box"], "embedding": best["embedding"]})
        if len(faces) == len(a["person"]["faces"]):
            for n in added:
                (_path(avatar_id) / "sources" / n).unlink(missing_ok=True)
            raise ValueError(f"{a['name']} was not found in these photos. Use photos where their face is clear.")
        m = np.mean([me] * len(a["person"]["faces"]) + [f.pop("embedding") for f in faces[len(a["person"]["faces"]):]], axis=0)
        a["person"] = {"faces": faces, "embedding": (m / np.linalg.norm(m)).round(5).tolist()}
        a["sources"] = names + added
        return _save(a)


def accept(avatar_id: str) -> dict:
    with _lock:
        a = get(avatar_id)
        if a["state"] != "draft":
            raise ValueError("only a drawn avatar waiting for you can be accepted")
        a["state"], a["error"] = "ready", None
        return _save(a)


def _area(box) -> float:
    return (box[2] - box[0]) * (box[3] - box[1])


def _face_upload(photo: Path, box: list) -> str:
    """The face as a square picture in uploads (shown when asking which person), like an avatar's card."""
    from PIL import Image, ImageOps

    with Image.open(photo) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        cx, cy, side = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2, max(box[2] - box[0], box[3] - box[1]) * 1.8
        name = f"{uuid.uuid4().hex[:12]}.jpg"
        im.crop((round(cx - side / 2), round(cy - side * 0.45), round(cx + side / 2), round(cy + side * 0.55))).resize((256, 256)).save(
            config.UPLOADS / name, quality=90)
    return name


def _heads(a: dict, job, step, progress) -> list[Path]:
    """The person's head and hair from each photo they are in (largest first, up to MAX_REFS): a square 2 face heights
    wide, on plain grey with the background removed (BiRefNet, when installed), so the photo's room, clothes and
    neighbours do not come along into scenes. Measured on real photos: 0.84 likeness in scenes, nothing leaked."""
    from PIL import Image, ImageOps

    d, files = _path(a["id"]), []
    faces = sorted(a["person"]["faces"], key=lambda f: -_area(f["box"]))[:MAX_REFS]
    cut = models.is_installed(models.BY_ID["birefnet"])
    for k, f in enumerate(faces):
        x1, y1, x2, y2 = f["box"]
        h = y2 - y1
        cx, cy, r = (x1 + x2) / 2, (y1 + y2) / 2 - 0.25 * h, 1.0 * h  # hair to neck: lower, the photo's clothes came along
        box = (round(cx - r), round(cy - r), round(cx + r), round(cy + r))
        with Image.open(d / "sources" / f["photo"]) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            head = Image.new("RGB", (box[2] - box[0], box[3] - box[1]), GREY)  # beyond the photo's edge: grey
            head.paste(im.crop((max(0, box[0]), max(0, box[1]), min(im.width, box[2]), min(im.height, box[3]))),
                       (max(0, -box[0]), max(0, -box[1])))
        out = output_path(job, "png", k + 1)  # 0 is where each BiRefNet step of this job writes its own result
        if cut:
            name = f"{uuid.uuid4().hex[:12]}.png"
            head.save(config.UPLOADS / name)
            try:
                alpha = step("birefnet", "birefnet", {"image": name}, lambda fr, s, k=k: progress((k + fr) / len(faces), "Cutting the person out"),
                             outputs=[])[0]
                with Image.open(alpha) as c:
                    head = Image.new("RGB", c.size, GREY)
                    head.paste(c, mask=c.getchannel("A"))
                alpha.unlink(missing_ok=True)
            finally:
                (config.UPLOADS / name).unlink(missing_ok=True)
        head.resize((768, 768), Image.Resampling.LANCZOS).save(out)
        files.append(out)
        job.outputs.append(str(out.relative_to(config.OUTPUTS)))
    return files


def start_model(p: dict) -> str:
    """The image model that draws a video's start frame: the one asked for, else the best one installed."""
    for m in (p.get("image_model"), "qwen-image-2.1", "qwen-image-2.1-turbo"):
        if isinstance(m, str) and m in models.BY_ID and models.BY_ID[m].kind == "image" and models.is_installed(models.BY_ID[m]):
            return m
    raise RuntimeError("An avatar video needs Qwen-Image 2.1 for its start frame. Install it from the Models screen.")


def _grid32(px) -> int:
    """Qwen-Image 2.1's edit pipeline needs sides in multiples of 32 (256..2048)."""
    return max(256, min(2048, round(int(px) / 32) * 32))
