"""Image generation with mflux (MLX, runs natively on the Apple GPU).

Params (all optional except prompt): prompt, negative_prompt, width, height, steps, guidance, seed, count,
image (an uploaded file name, for image-to-image) and strength (0..1, how much of that image to keep).
"""

import random

from mflux.models.common.config import ModelConfig
from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21

from .. import config
from . import output_path
from .memory import cap_mlx

CONFIGS = {
    "qwen-image-2.1": ModelConfig.qwen_image_21,
    "qwen-image-2.1-turbo": ModelConfig.qwen_image_21_turbo,
}


class _Progress:
    """mflux in-loop callback -> job progress. Raising here (jobs.Cancelled) stops the denoising loop."""

    def __init__(self, report, index, count):
        self.report, self.index, self.count = report, index, count

    def call_in_loop(self, t, seed, prompt, latents, config, time_steps):
        done = (time_steps.n + 1) / max(1, time_steps.total)
        self.report((self.index + done) / self.count, f"Image {self.index + 1}/{self.count} · step {time_steps.n + 1}/{time_steps.total}")


class Engine:
    def __init__(self):
        self._models: dict[tuple, QwenImage21] = {}

    def _model(self, model_id: str) -> QwenImage21:
        precision = config.settings()["image_precision"]
        key = (model_id, precision)
        cap_mlx()  # before loading and before every job: never take the memory macOS needs (engines/memory.py)
        if key not in self._models:
            self._models.clear()  # a precision change replaces the loaded copy instead of keeping two
            quantize = None if precision == "bf16" else int(precision)
            self._models[key] = QwenImage21(quantize=quantize, model_config=CONFIGS[model_id]())
        return self._models[key]

    def run(self, job, model, progress):
        p = job.params
        d = model.defaults
        progress(0, "Loading model")
        qwen = self._model(model.id)
        count = max(1, min(8, int(p.get("count", 1))))
        seed = int(p.get("seed") if p.get("seed") not in (None, "", -1) else random.randrange(2**31))
        image = str(config.UPLOADS / p["image"]) if p.get("image") else None
        outputs = []
        for i in range(count):
            cb = _Progress(progress, i, count)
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
