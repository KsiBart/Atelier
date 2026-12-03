"""The model catalog and its downloader.

To add a model: append a Model to CATALOG with the engine that runs it (see atelier/engines/__init__.py).
Downloads go to config.HF_CACHE (the Atelier drive) and are tracked per model in `<models>/<id>.installed`.
"""

import fnmatch
import json
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import PurePosixPath

from huggingface_hub import HfApi, hf_hub_download
from huggingface_hub.errors import GatedRepoError

from . import config


@dataclass(frozen=True)
class Model:
    id: str
    name: str
    kind: str  # "image" | "video" | "faceswap"
    engine: str  # key in engines.ENGINES
    description: str
    repo: str | None = None  # Hugging Face repo; None for engines that install themselves (FaceFusion)
    size_gb: float = 0
    ignore: tuple[str, ...] = ()  # glob patterns of repo files we never need
    defaults: dict = field(default_factory=dict)  # default generation settings shown in the UI
    license_url: str | None = None


CATALOG: list[Model] = [
    Model(
        id="qwen-image-2.1",
        name="Qwen-Image 2.1",
        kind="image",
        engine="mlx_image",
        description="Best open image model. Photoreal, sharp text, follows long prompts. Native MLX.",
        repo="Qwen/Qwen-Image-2.1",
        size_gb=33.1,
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
        size_gb=95,
        ignore=("transformer_full/*", "*distilled-lora*", "prompt_enhancer/*", "README.md", ".gitattributes"),
        defaults={"steps": 30, "guidance": 3.0, "width": 768, "height": 512, "frames": 121, "fps": 24},
        license_url="https://huggingface.co/Lightricks/LTX-2.5-Diffusers",
    ),
    Model(
        id="facefusion",
        name="FaceFusion 3.9",
        kind="faceswap",
        engine="facefusion",
        description="Face swap for images and video. Keeps FaceFusion's own content filter.",
        size_gb=2,
        license_url="https://github.com/facefusion/facefusion/blob/master/LICENSE.md",
    ),
]

BY_ID = {m.id: m for m in CATALOG}


def _marker(model: Model):
    return config.MODELS / f"{model.id}.installed"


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
    if is_installed(model):
        p = {"state": "installed"}
    return asdict(model) | {"status": p or {"state": "available"}}


def plan_files(repo: str, ignore: tuple[str, ...]) -> list[tuple[str, int]]:
    """Files to fetch with their sizes. In folders with a sharded-weights index, keep only the shards the index uses:
    some repos ship two shardings of the same weights and we must not download both."""
    api = HfApi()
    info = api.model_info(repo, files_metadata=True)
    files = {s.rfilename: s.size or 0 for s in info.siblings}
    keep = {f: s for f, s in files.items() if not any(fnmatch.fnmatch(f, p) for p in ignore)}
    for idx in [f for f in keep if f.endswith(".safetensors.index.json")]:
        folder = str(PurePosixPath(idx).parent)
        used = set(json.load(open(hf_hub_download(repo, idx)))["weight_map"].values())
        for f in list(keep):
            if f.endswith(".safetensors") and str(PurePosixPath(f).parent) == folder and PurePosixPath(f).name not in used:
                del keep[f]
    return sorted(keep.items())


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
            files = plan_files(model.repo, model.ignore)
            total = sum(s for _, s in files)
            set_(state="downloading", done=0, total=total)
            done = 0
            for name, size in files:
                hf_hub_download(model.repo, name)
                done += size
                set_(done=done)
            _marker(model).write_text(time.strftime("%Y-%m-%d %H:%M:%S"))
        set_(state="installed")
    except GatedRepoError:
        set_(state="gated", error=f"Request access on {model.license_url}, then sign in with `hf auth login`.")
    except Exception as e:  # shown in the Models screen; the user can retry
        set_(state="error", error=str(e))


def start_download(model: Model) -> None:
    with _lock:
        if _progress.get(model.id, {}).get("state") == "downloading":
            return
        _progress[model.id] = {"state": "downloading", "done": 0, "total": 0}
    threading.Thread(target=_download, args=(model,), daemon=True, name=f"download-{model.id}").start()
