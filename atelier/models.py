"""The model catalog and its downloader.

To add a model: append a Model to CATALOG with the engine that runs it (see atelier/engines/__init__.py).
Downloads go to config.HF_CACHE (the Atelier drive) and are tracked per model in `<models>/<id>.installed`.
"""

import fnmatch
import json
import re
import threading
import time
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import PurePosixPath

from huggingface_hub import HfApi, hf_hub_download, scan_cache_dir
from huggingface_hub.errors import GatedRepoError

from . import config


@dataclass(frozen=True)
class Model:
    id: str
    name: str
    kind: str  # "image" | "video" | "faceswap" | "upscale" | "remove_background"
    engine: str  # key in engines.ENGINES
    description: str
    repo: str | None = None  # Hugging Face repo; None for engines that install themselves (FaceFusion)
    size_gb: float = 0
    ignore: tuple[str, ...] = ()  # glob patterns of repo files we never need
    defaults: dict = field(default_factory=dict)  # default generation settings shown in the UI
    license_url: str | None = None
    peak_gb: float = 0  # memory a job takes at its peak, model load included (M5 Ultra, bf16); engines/memory.py waits for it


CATALOG: list[Model] = [
    Model(
        id="qwen-image-2.1",
        name="Qwen-Image 2.1",
        kind="image",
        engine="mlx_image",
        description="Best open image model. Photoreal, sharp text, follows long prompts. Native MLX.",
        repo="Qwen/Qwen-Image-2.1",
        size_gb=33.1,
        peak_gb=54,  # editing a photo; text to image ~46
        defaults={"steps": 40, "guidance": 1.0, "width": 1024, "height": 1024},
        license_url="https://huggingface.co/Qwen/Qwen-Image-2.1",
    ),
    Model(
        id="qwen-image-2.1-turbo",
        name="Qwen-Image 2.1 Turbo",
        kind="image",
        engine="mlx_image",
        description="8-step version of Qwen-Image 2.1 for fast drafts.",
        repo="Qwen/Qwen-Image-2.1-Turbo",
        size_gb=32.5,
        peak_gb=54,
        defaults={"steps": 8, "guidance": 1.0, "width": 1024, "height": 1024},
        license_url="https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo",
    ),
    Model(
        id="ltx-2.5",
        name="LTX-2.5",
        kind="video",
        engine="ltx_video",
        description="Realistic short video with sound, from text or from a start image.",
        repo="Lightricks/LTX-2.5-Diffusers",
        size_gb=62,
        peak_gb=72,
        ignore=("transformer_full/*", "*distilled-lora*", "prompt_enhancer/*", "README.md", ".gitattributes"),
        defaults={"width": 1280, "height": 704, "frames": 121, "fps": 24},
        license_url="https://huggingface.co/Lightricks/LTX-2.5-Diffusers",
    ),
    Model(
        id="seedvr2-7b",
        name="SeedVR2 7B",
        kind="upscale",
        engine="mlx_upscale",
        description="Upscaler for your results (×2, ×4): adds real detail instead of blurring. One step, native MLX.",
        repo="numz/SeedVR2_comfyUI",  # ByteDance's SeedVR2 as safetensors, the files mflux loads (Apache 2.0)
        size_gb=17,
        peak_gb=37,
        ignore=("*fp8*", "*3b*", "*sharp*", "README.md", ".gitattributes"),
        license_url="https://huggingface.co/ByteDance-Seed/SeedVR2-7B",
    ),
    Model(
        id="birefnet",
        name="BiRefNet",
        kind="remove_background",
        engine="birefnet",
        description="Removes the background of your results: a transparent PNG at full size, hair included.",
        repo="ZhengPeng7/BiRefNet",
        size_gb=0.44,
        peak_gb=10,  # 9.4 GB process footprint at peak, fp32 at 1024² (M5 Ultra)
        ignore=("*.py", "requirements.txt", "README.md", ".gitattributes", ".gitignore"),  # weights only: its code is vendored (engines/birefnet_arch.py)
        license_url="https://huggingface.co/ZhengPeng7/BiRefNet",
    ),
    Model(
        id="facefusion",
        name="FaceFusion 3.9",
        kind="faceswap",
        engine="facefusion",
        description="Face swap for images and video. Keeps FaceFusion's own content filter.",
        size_gb=2,
        peak_gb=4,
        license_url="https://github.com/facefusion/facefusion/blob/master/LICENSE.md",
    ),
]

BY_ID = {m.id: m for m in CATALOG}


def _marker(model: Model):
    return config.MODELS / f"{model.id}.installed"


def installed_revision(model: Model) -> str | None:
    """The Hugging Face commit the installed files came from (markers before 0.2 hold only a date: None)."""
    try:
        return json.loads(_marker(model).read_text()).get("revision")
    except (OSError, ValueError, AttributeError):
        return None


def is_installed(model: Model) -> bool:
    if model.engine == "facefusion":
        from .engines.facefusion import is_installed as ff_installed

        return ff_installed()
    return _marker(model).exists()


# --- downloads -------------------------------------------------------------------------------------------

_progress: dict[str, dict] = {}  # model id -> {"state", "done", "total", "error"}
_lock = threading.Lock()


def status(model: Model) -> dict:
    with _lock:
        p = dict(_progress.get(model.id, {}))
    if is_installed(model) and p.get("state") != "downloading":  # an update in progress keeps showing its progress
        p = {"state": "installed"}
    return asdict(model) | {"status": p or {"state": "available"}, "update": _updates.get("models", {}).get(model.id)}


def plan_files(repo: str, ignore: tuple[str, ...]) -> tuple[list[tuple[str, int]], str]:
    """Files to fetch with their sizes, and the commit they belong to. In folders with a sharded-weights index, keep
    only the shards the index uses: some repos ship two shardings of the same weights and we must not download both."""
    info = HfApi().model_info(repo, files_metadata=True)
    files = {s.rfilename: s.size or 0 for s in info.siblings}
    keep = {f: s for f, s in files.items() if not any(fnmatch.fnmatch(f, p) for p in ignore)}
    for idx in [f for f in keep if f.endswith(".safetensors.index.json")]:
        folder = str(PurePosixPath(idx).parent)
        used = set(json.load(open(hf_hub_download(repo, idx, revision=info.sha)))["weight_map"].values())
        for f in list(keep):
            if f.endswith(".safetensors") and str(PurePosixPath(f).parent) == folder and PurePosixPath(f).name not in used:
                del keep[f]
    return sorted(keep.items()), info.sha


def _drop_old_revisions(repo: str, keep: str) -> None:
    """After an update, free the disk space the previous weights used (files shared with the new commit stay)."""
    cache = scan_cache_dir(config.HF_CACHE)
    old = [r.commit_hash for repo_info in cache.repos if repo_info.repo_id == repo for r in repo_info.revisions if r.commit_hash != keep]
    if old:
        cache.delete_revisions(*old).execute()


def _download(model: Model):
    def set_(**kw):
        with _lock:
            _progress[model.id] = _progress.get(model.id, {}) | kw

    try:
        if model.engine == "facefusion":
            from .engines.facefusion import install

            set_(state="downloading", done=0, total=1)
            install(lambda frac: set_(done=frac, total=1))
        else:
            files, sha = plan_files(model.repo, model.ignore)
            total = sum(s for _, s in files)
            set_(state="downloading", done=0, total=total)
            done = 0
            for name, size in files:
                for attempt in range(1, RETRIES + 1):
                    watch = threading.Thread(target=_watch_bytes, args=(model.repo, done, set_, stop := threading.Event()), daemon=True)
                    watch.start()
                    try:
                        hf_hub_download(model.repo, name, revision=sha)  # resumes a partial file
                        break
                    except GatedRepoError:
                        raise
                    except Exception:  # a stalled (10 s without bytes) or dropped connection
                        if attempt == RETRIES:
                            raise
                        set_(stage=f"Connection stalled, retrying ({attempt} of {RETRIES - 1})")
                        time.sleep(RETRY_WAIT)
                    finally:
                        stop.set()
                        watch.join()
                done += size
                set_(done=done, stage="")
            _marker(model).write_text(json.dumps({"installed": time.strftime("%Y-%m-%d %H:%M:%S"), "revision": sha}))
            _drop_old_revisions(model.repo, sha)
            _updates.get("models", {}).pop(model.id, None)
        set_(state="installed")
    except GatedRepoError:
        set_(state="gated", error=f"Request access on {model.license_url}, then sign in under Settings → Hugging Face.")
    except Exception as e:  # shown in the Models screen; the user can retry
        set_(state="error", error=str(e))


RETRIES, RETRY_WAIT = 4, 5  # tries per file; a retry resumes where the last one stopped


def _watch_bytes(repo: str, done: int, set_, stop: threading.Event) -> None:
    """Live progress inside a big file (a 10 GB shard otherwise froze the bar for minutes): the partial file's size."""
    blobs = config.HF_CACHE / f"models--{repo.replace('/', '--')}" / "blobs"
    while not stop.wait(1):
        try:
            set_(done=done + sum(f.stat().st_size for f in blobs.glob("*.incomplete")))
        except OSError:
            pass


def start_download(model: Model) -> None:
    with _lock:
        if _progress.get(model.id, {}).get("state") == "downloading":
            return
        _progress[model.id] = {"state": "downloading", "done": 0, "total": 0}
    threading.Thread(target=_download, args=(model,), daemon=True, name=f"download-{model.id}").start()


# --- update checks ---------------------------------------------------------------------------------------
# Two kinds of news, checked on launch and every 12 h while `check_model_updates` is on:
#  1. an installed model whose publisher pushed new weights (its repo's commit differs from the installed one);
#  2. a new model from a publisher we follow, newer than the models in CATALOG. Atelier can't run a new
#     architecture before its engine supports it, so these are listed as news, not offered for download.

WATCH = [  # (publisher, search text, full-name pattern of a new base model, family label). LoRAs and helper repos don't match.
    ("Qwen", "Qwen-Image", r"Qwen-Image-\d+(\.\d+)*(-Turbo)?", "Qwen-Image"),
    ("Lightricks", "LTX", r"LTX-\d+(\.\d+)*(-Diffusers)?", "LTX"),
]
UPDATES_FILE = config.APP_DIR / "model-updates.json"
CHECK_EVERY = 12 * 3600
_updates: dict = {}


def _load_updates() -> None:
    try:
        _updates.update(json.loads(UPDATES_FILE.read_text()))
    except (OSError, ValueError):
        pass


def check_updates() -> dict:
    api = HfApi()
    found: dict = {"checked": time.time(), "models": {}, "new": [], "errors": []}
    for model in CATALOG:
        if not model.repo or not is_installed(model):
            continue
        try:
            sha = api.model_info(model.repo).sha
        except Exception as e:
            found["errors"].append(f"{model.name}: {type(e).__name__}")
            continue
        have = installed_revision(model)
        if have is None:  # installed before revisions were recorded: the current commit becomes the baseline
            _marker(model).write_text(json.dumps({"installed": "unknown", "revision": sha}))
        elif have != sha:
            found["models"][model.id] = {"revision": sha[:8], "url": f"https://huggingface.co/{model.repo}/commits/main"}
    known = {m.repo for m in CATALOG if m.repo}
    for author, contains, pattern, family in WATCH:
        try:
            ours = [api.model_info(m.repo).created_at for m in CATALOG if m.repo and m.repo.split("/")[0] == author]
            newest_ours = max(ours) if ours else None
            for m in api.list_models(author=author, search=contains, sort="created_at", limit=20):
                if m.id in known or not re.fullmatch(pattern, m.id.split("/")[1]) or (newest_ours and m.created_at and m.created_at <= newest_ours):
                    continue
                found["new"].append({"repo": m.id, "family": family, "created": m.created_at.isoformat() if m.created_at else None,
                                     "url": f"https://huggingface.co/{m.id}"})
        except Exception as e:
            found["errors"].append(f"{author}: {type(e).__name__}")
    try:  # FaceFusion ships as GitHub releases; Atelier pins a tested version (engines/facefusion.py VERSION)
        from . import updates as app_updates
        from .engines.facefusion import VERSION as ff_version

        req = urllib.request.Request("https://api.github.com/repos/facefusion/facefusion/releases/latest",
                                     headers={"User-Agent": f"{config.BRAND['short_name']}-updater"})
        with urllib.request.urlopen(req, timeout=10) as r:
            tag = json.load(r)["tag_name"]
        if app_updates.newer(tag, ff_version):
            found["new"].append({"repo": "facefusion/facefusion", "family": "FaceFusion", "version": tag,
                                 "url": f"https://github.com/facefusion/facefusion/releases/tag/{tag}"})
    except Exception as e:
        found["errors"].append(f"FaceFusion: {type(e).__name__}")
    _updates.clear()
    _updates.update(found)
    UPDATES_FILE.write_text(json.dumps(found, indent=2))
    return found


def updates() -> dict:
    return dict(_updates)


def start_background_checks() -> None:
    _load_updates()

    def loop():
        while True:
            if config.settings()["check_model_updates"] and time.time() - _updates.get("checked", 0) > CHECK_EVERY:
                try:
                    check_updates()
                except Exception:  # offline: try again next round
                    pass
            time.sleep(600)

    threading.Thread(target=loop, daemon=True, name="model-update-check").start()
