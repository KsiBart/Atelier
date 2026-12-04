"""Image generation with mflux (MLX, runs natively on the Apple GPU).

Params (all optional except prompt): prompt, negative_prompt, width, height, steps, guidance, seed, count,
image (an uploaded file name, for image-to-image) and strength (0..1, how much of that image to keep).
"""

import io
import random
import time
from pathlib import Path

import numpy as np

import mlx.core as mx
from PIL import Image
from mflux.models.common.config import ModelConfig
from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21

from .. import config
from . import PREVIEWS, output_path, read_ahead
from ..models import BY_ID
from .memory import cap_mlx

CONFIGS = {
    "qwen-image-2.1": ModelConfig.qwen_image_21,
    "qwen-image-2.1-turbo": ModelConfig.qwen_image_21_turbo,
}


_FIT = np.load(Path(__file__).with_name("qwen_preview.npz"))  # scripts/fit_preview.py: 64 latent channels -> 4x4 RGB


def preview(latents, width: int, height: int) -> bytes:
    """A soft JPEG of the image so far, straight from the latents (no VAE): 1/4 of the final size."""
    gh, gw, b = height // 16, width // 16, int(_FIT["block"])
    lat = np.array(latents.astype(mx.float32)).reshape(gh * gw, 64)
    px = (lat @ _FIT["weight"] + _FIT["bias"]).reshape(gh, gw, b, b, 3).transpose(0, 2, 1, 3, 4).reshape(gh * b, gw * b, 3)
    buf = io.BytesIO()
    Image.fromarray(((np.clip(px, -1, 1) + 1) * 127.5).astype(np.uint8)).save(buf, "JPEG", quality=80)
    return buf.getvalue()


def _guess(latents, prev, scheduler, t):
    """The model's current guess of the finished image, not the half-noisy latents: each step is an Euler step
    latents = prev + (sigma[t+1] - sigma[t]) * v, and the clean image is latents - sigma[t+1] * v. Early previews
    then show the picture instead of noise. Falls back to the latents when the scheduler has no sigmas."""
    sig = getattr(scheduler, "_sigmas", None)
    if prev is None or sig is None:
        return latents
    now, nxt = float(sig[t]), float(sig[t + 1])
    if nxt == now:
        return latents
    return latents - nxt * (latents - prev) / (nxt - now)


class _Progress:
    """mflux in-loop callback -> job progress and a live preview. Raising here (jobs.Cancelled) stops the loop."""

    def __init__(self, report, index, count, job=None):
        self.report, self.index, self.count, self.job, self.last, self.prev = report, index, count, job, 0.0, None

    def call_in_loop(self, t, seed, prompt, latents, config, time_steps):
        if self.job and time.time() - self.last > 0.3:  # a few per second is plenty to watch
            PREVIEWS[self.job.id] = preview(_guess(latents, self.prev, config.scheduler, t), config.width, config.height)
            self.last = time.time()
        self.prev = latents
        done = (time_steps.n + 1) / max(1, time_steps.total)
        self.report((self.index + done) / self.count, f"Image {self.index + 1}/{self.count} · step {time_steps.n + 1}/{time_steps.total}")


class Engine:
    def __init__(self):
        self._models: dict[tuple, QwenImage21] = {}

    def _model(self, model_id: str, progress) -> QwenImage21:
        precision = config.settings()["image_precision"]
        key = (model_id, precision)
        cap_mlx()  # before loading and before every job: never take the memory macOS needs (engines/memory.py)
        if key not in self._models:
            self._models.clear()  # a precision change replaces the loaded copy instead of keeping two
            quantize = None if precision == "bf16" else int(precision)
            snapshot = _snapshot(BY_ID[model_id].repo)
            if snapshot:
                read_ahead(sorted(snapshot.rglob("*.safetensors")), progress)
            self._models[key] = QwenImage21(quantize=quantize, model_config=CONFIGS[model_id]())
        return self._models[key]

    def run(self, job, model, progress):
        p = job.params
        d = model.defaults
        progress(0, "Loading model")
        qwen = self._model(model.id, progress)
        count = max(1, min(8, int(p.get("count", 1))))
        seed = int(p.get("seed") if p.get("seed") not in (None, "", -1) else random.randrange(2**31))
        image = str(config.UPLOADS / p["image"]) if p.get("image") else None
        outputs = []
        for i in range(count):
            cb = _Progress(progress, i, count, job)
            qwen.callbacks.register(cb)
            try:
                result = qwen.generate_image(
                    seed=seed + i,
                    prompt=p["prompt"],
                    negative_prompt=p.get("negative_prompt") or None,
                    num_inference_steps=int(p.get("steps", d["steps"])),
                    guidance=float(p.get("guidance", d["guidance"])),
                    width=_snap(p.get("width", d["width"])),
                    height=_snap(p.get("height", d["height"])),
                    image_path=image,
                    image_strength=float(p["strength"]) if image and p.get("strength") is not None else None,
                )
            finally:
                qwen.callbacks.in_loop.remove(cb)
            out = output_path(job, "png", i)
            result.image.save(out)
            outputs.append(out)
            job.outputs.append(str(out.relative_to(config.OUTPUTS)))  # shown while the rest render; kept if cancelled
            progress((i + 1) / count, f"Image {i + 1} of {count} ready")
        job.params["seed"] = seed  # so the gallery can show and reuse it
        return outputs

    def unload(self):
        self._models.clear()


def _snap(px) -> int:
    """Qwen-Image 2.1 works on 16 px tiles; round to the nearest multiple of 16 within 256..2048."""
    return max(256, min(2048, round(int(px) / 16) * 16))


def _snapshot(repo: str) -> Path | None:
    """The installed snapshot folder of a Hugging Face repo, or None (then mflux finds the files itself)."""
    from huggingface_hub import try_to_load_from_cache

    for probe in ("model_index.json", "config.json"):
        hit = try_to_load_from_cache(repo, probe)
        if isinstance(hit, str):
            return Path(hit).parent
    return None
