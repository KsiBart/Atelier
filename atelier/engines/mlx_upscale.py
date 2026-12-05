"""Upscale engine: SeedVR2 7B (ByteDance, Apache 2.0) through mflux on MLX. One diffusion step, tiled VAE decode.

A job's params: image (an upload: usually a result copied with POST /api/jobs/<id>/use), scale (2 or 4). The factor
asked for is lowered when the output would not fit: in MAX_SIDE, or in the memory free right now (measured: about
GB_PER_MP of working memory per output megapixel on top of the 17 GB model; 2720x1536 took 19 GB on an M5 Ultra).
Too little memory for even MIN_FACTOR: the job fails with a clear message instead of pushing the Mac into swap.
"""

import random

import mlx.core as mx
from mflux.models.common.config import ModelConfig
from mflux.models.seedvr2.variants.upscale.seedvr2 import SeedVR2
from mflux.utils.scale_factor import ScaleFactor
from PIL import Image

from .. import config
from . import output_path
from .memory import cap_mlx, release_mlx

MAX_SIDE = 4096
GB_PER_MP = 5.0  # measured ~4.6, plus a margin
MIN_FACTOR = 1.25  # less than this is not worth a job


def factor(width: int, height: int, scale: float, free_bytes: int | None = None) -> float:
    """The scale actually used: what was asked, lowered so the long side stays within MAX_SIDE and the output's
    pixels fit in `free_bytes` of working memory."""
    f = min(float(scale), MAX_SIDE / max(width, height))
    if free_bytes is not None:
        max_pixels = free_bytes / 2**30 / GB_PER_MP * 1e6
        f = min(f, (max_pixels / (width * height)) ** 0.5)
    return f


class Engine:
    def __init__(self):
        self._model = None

    def run(self, job, model, progress):
        try:
            return self._upscale(job, model, progress)
        finally:  # the working buffers (GBs per output megapixel) leave MLX's cache, as in mlx_image
            release_mlx()

    def _upscale(self, job, model, progress):
        p = job.params
        src = config.UPLOADS / p["image"]
        with Image.open(src) as im:
            w, h = im.size
            transparent = im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info
            alpha = im.convert("RGBA").getchannel("A") if transparent else None  # SeedVR2 works on RGB: put it back after
        progress(0.05, "Loading the upscaler")
        cap_mlx()  # before loading and before every job (engines/memory.py)
        if self._model is None:
            self._model = SeedVR2(model_config=ModelConfig.seedvr2_7b())
        limit = cap_mlx()
        free = limit - mx.get_active_memory() - mx.get_cache_memory() if limit else None
        f = factor(w, h, p.get("scale", 2), free)
        if f < MIN_FACTOR:
            raise RuntimeError(f"Not enough free memory to upscale {w}×{h} right now ({(free or 0) / 2**30:.0f} GB free). "
                               "Unload models or close other apps, then try again.")
        progress(0.3, f"Upscaling ×{round(f, 2):g} to about {int(w * f)}×{int(h * f)}")  # the model rounds the size a little
        result = self._model.generate_image(seed=random.randrange(2**31), image_path=str(src), resolution=ScaleFactor(f))
        out = output_path(job, "png")
        image = result.image
        if alpha is not None:  # a Remove background result: without this its removed background comes back
            image = image.convert("RGB")
            image.putalpha(alpha.resize(image.size, Image.LANCZOS))
        image.save(out)
        job.params["scale_used"] = round(f, 2)
        progress(1.0, "Done")
        return [out]

    def unload(self):
        self._model = None
        release_mlx()
