"""Video (with sound) from LTX-2.5 through diffusers on the Apple GPU (PyTorch MPS).

Params: prompt, negative_prompt, width, height, frames, fps, steps, guidance, seed,
image (uploaded start frame; switches to image-to-video).
The whole pipeline stays on the GPU: on 128 GB+ Macs no CPU offload is needed.
"""

import random

import torch
from diffusers import LTX2ImageToVideoPipeline, LTX2Pipeline
from diffusers.utils import encode_video, load_image

from .. import config
from . import output_path

DEFAULT_NEGATIVE = "worst quality, inconsistent motion, blurry, jittery, distorted, watermark"


class Engine:
    def __init__(self):
        self._t2v = None
        self._i2v = None
        self._offload = None

    def _pipes(self, repo: str):
        offload = config.settings()["video_cpu_offload"]
        if self._t2v is None or offload != self._offload:
            self.unload()
            pipe = LTX2Pipeline.from_pretrained(repo, torch_dtype=torch.bfloat16)
            if offload:  # sub-models visit the GPU only while they run: slower, far less memory
                pipe.enable_model_cpu_offload(device="mps")
            else:
                pipe.to("mps")
            self._t2v, self._offload = pipe, offload
            self._i2v = LTX2ImageToVideoPipeline.from_pipe(pipe)  # same weights, no second copy
        return self._t2v, self._i2v

    def run(self, job, model, progress):
        p, d = job.params, model.defaults
        progress(0, "Loading model")
        t2v, i2v = self._pipes(model.repo)
        steps = int(p.get("steps", d["steps"]))
        seed = int(p.get("seed") if p.get("seed") not in (None, "", -1) else random.randrange(2**31))
        fps = float(p.get("fps", d["fps"]))
        frames = int(p.get("frames", d["frames"]))
        frames = (frames - 1) // 8 * 8 + 1  # LTX needs 8n+1 frames

        def on_step(pipe, i, t, kwargs):
            progress((i + 1) / steps * 0.95, f"Step {i + 1}/{steps}")
            return kwargs

        args = dict(
            prompt=p["prompt"],
            negative_prompt=p.get("negative_prompt") or DEFAULT_NEGATIVE,
            width=_snap(p.get("width", d["width"])),
            height=_snap(p.get("height", d["height"])),
            num_frames=frames,
            frame_rate=fps,
            num_inference_steps=steps,
            guidance_scale=float(p.get("guidance", d["guidance"])),
            generator=torch.Generator("mps").manual_seed(seed),
            callback_on_step_end=on_step,
            output_type="np",
            return_dict=False,
        )
        if p.get("image"):
            video, audio = i2v(image=load_image(str(config.UPLOADS / p["image"])), **args)
        else:
            video, audio = t2v(**args)
        progress(0.97, "Encoding video")
        out = output_path(job, "mp4")
        encode_video(
            video[0],
            fps=fps,
            output_path=str(out),
            audio=audio[0].float().cpu(),
            audio_sample_rate=t2v.vocoder.config.output_sampling_rate,
        )
        job.params["seed"] = seed
        return [out]

    def unload(self):
        self._t2v = self._i2v = None
        import gc

        gc.collect()
        torch.mps.empty_cache()


def _snap(px) -> int:
    """LTX works on 32 px blocks."""
    return max(256, min(1920, round(int(px) / 32) * 32))
