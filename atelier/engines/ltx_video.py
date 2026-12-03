"""Video (with sound) from LTX-2.5 through diffusers on the Apple GPU (PyTorch MPS).

Params: prompt, negative_prompt, width, height, frames, fps, steps, guidance, seed,
image (uploaded start frame; switches to image-to-video), fast (distilled LoRA: 8 steps, one pass each).
fast is NOT exposed in the UI: on 2026-12-03 it produced dark, blocky frames that ignored the prompt. The distilled
LoRA likely needs LTX's two-stage (DFR) pipeline rather than LTX2Pipeline; fix and verify before showing it.
The whole pipeline stays on the GPU: on 128 GB+ Macs no CPU offload is needed.

Measured on an M5 Ultra, 768×512, 49 frames: full quality 30 steps ≈ 8 min (3-4 transformer passes per step for
guidance); fast ≈ 8 steps × 1 pass.
"""

import random
import re
import subprocess
from pathlib import Path

import torch
from diffusers import LTX2ImageToVideoPipeline, LTX2Pipeline
from diffusers.pipelines.ltx2.utils import DISTILLED_SIGMA_VALUES
from diffusers.utils import encode_video, load_image
from huggingface_hub import try_to_load_from_cache

from .. import config
from . import output_path

DEFAULT_NEGATIVE = "worst quality, inconsistent motion, blurry, jittery, distorted, watermark"
DISTILLED_LORA = "ltx-2.5-22b-distilled-lora-450-bf16.safetensors"


class Engine:
    def __init__(self):
        self._t2v = None
        self._i2v = None
        self._offload = None
        self._fast = False

    def _pipes(self, repo: str):
        offload = config.settings()["video_cpu_offload"]
        if self._t2v is None or offload != self._offload:
            self.unload()
            cap_gpu_memory()
            # Load from the local snapshot folder, never the repo id: given an id, diffusers downloads the whole 174 GB
            # repo, and with local_files_only it rejects a snapshot missing files we deliberately skip.
            # prompt_enhancer=None: optional component the installer doesn't download.
            index = try_to_load_from_cache(repo, "model_index.json")
            if not isinstance(index, str):
                raise RuntimeError(f"{repo} is not installed. Install it from the Models screen.")
            pipe = LTX2Pipeline.from_pretrained(str(Path(index).parent), dtype=torch.bfloat16, prompt_enhancer=None)  # `dtype`: diffusers 0.43 ignores the old `torch_dtype` here and loads float32 (2x memory)
            # Metal has no float64; LTX computes its RoPE frequencies in float64 by default. float32 is plenty there.
            for part in (pipe.transformer, pipe.connectors):
                for module in part.modules():
                    if getattr(module, "double_precision", False):
                        module.double_precision = False
            # Decode in spatial and temporal tiles. Decoding 121 frames at 1280×704 in one piece exhausted 256 GB
            # of memory (2026-12-03); tiles keep the decoder's memory bounded at any length or size.
            pipe.vae.enable_tiling()
            pipe.vae.use_framewise_decoding = True
            if offload:  # sub-models visit the GPU only while they run: slower, far less memory
                pipe.enable_model_cpu_offload(device="mps")
            else:
                pipe.to("mps")
            lora = try_to_load_from_cache(repo, DISTILLED_LORA)
            self._fast = isinstance(lora, str)
            if self._fast:  # loaded once, switched on per job
                pipe.load_lora_weights(lora, adapter_name="distilled")
            self._t2v, self._offload = pipe, offload
            # Same weights, no second copy. dtype is required: without it from_pipe converts the SHARED modules to
            # float32 in place (66 -> 182 GB, 2026-12-03), which made video slow and ran the Mac out of memory.
            self._i2v = LTX2ImageToVideoPipeline.from_pipe(pipe, dtype=torch.bfloat16)
        return self._t2v, self._i2v

    def run(self, job, model, progress):
        p, d = job.params, model.defaults
        progress(0, "Loading model")
        t2v, i2v = self._pipes(model.repo)
        fast = bool(p.get("fast"))
        if fast and not self._fast:
            raise RuntimeError("Fast mode needs the distilled LoRA. Reinstall LTX-2.5 from the Models screen.")
        steps = len(DISTILLED_SIGMA_VALUES) if fast else int(p.get("steps", d["steps"]))
        seed = int(p.get("seed") if p.get("seed") not in (None, "", -1) else random.randrange(2**31))
        fps = float(p.get("fps", d["fps"]))
        frames = int(p.get("frames", d["frames"]))
        frames = (frames - 1) // 8 * 8 + 1  # LTX needs 8n+1 frames

        def on_step(pipe, i, t, kwargs):
            torch.mps.synchronize()  # Metal queues work asynchronously: without this the bar races ahead of the GPU
            progress((i + 1) / steps * 0.95, f"Step {i + 1}/{steps}")
            return kwargs

        args = dict(
            prompt=p["prompt"],
            negative_prompt=p.get("negative_prompt") or DEFAULT_NEGATIVE,
            width=_snap(p.get("width", d["width"])),
            height=_snap(p.get("height", d["height"])),
            num_frames=frames,
            frame_rate=fps,
            generator=torch.Generator("mps").manual_seed(seed),
            callback_on_step_end=on_step,
            output_type="np",
            return_dict=False,
        )
        if fast:  # distilled schedule, trained without guidance: one transformer pass per step
            t2v.enable_lora()
            t2v.set_adapters(["distilled"], [1.0])
            args |= dict(sigmas=DISTILLED_SIGMA_VALUES, guidance_scale=1.0, stg_scale=0.0, modality_scale=1.0,
                         audio_guidance_scale=1.0, audio_stg_scale=0.0, audio_modality_scale=1.0)
        else:
            if self._fast:
                t2v.disable_lora()
            args |= dict(num_inference_steps=steps, guidance_scale=float(p.get("guidance", d["guidance"])))
        cap_gpu_memory()
        try:
            if p.get("image"):
                video, audio = i2v(image=load_image(str(config.UPLOADS / p["image"])), **args)
            else:
                video, audio = t2v(**args)
        except RuntimeError as e:
            if "out of memory" not in str(e):
                raise
            raise RuntimeError("Not enough memory for this video. Try fewer seconds, a smaller shape, or Fast mode.") from None
        finally:
            torch.mps.empty_cache()  # give the activations back so the next job (or another app) gets the memory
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


# --- memory guard (lessons from the ComfyUI mps_fixes work, 2026-11-09/12) ---------------------------------
# PyTorch's own MPS limit is 1.7x the recommended GPU memory (408 GB on a 256 GB Mac), so nothing stops an overrun
# before macOS kills the process or the whole Mac runs out of memory. A cap set before each job turns an overrun into
# a normal "out of memory" error: what this job may use = what we hold + free memory + file cache - a margin.
GPU_CEILING = 0.75  # of torch.mps.recommended_max_memory(): leaves room for other apps
GPU_MARGIN = 16 * 2**30
GPU_FLOOR = 48 * 2**30


def _free_and_file_cache() -> tuple[int, int]:
    out = subprocess.run(["vm_stat"], capture_output=True, text=True, timeout=5).stdout
    page = int(re.search(r"page size of (\d+) bytes", out).group(1))
    return tuple(int(re.search(name + r":\s+(\d+)", out).group(1)) * page for name in ("Pages free", "File-backed pages"))


def cap_gpu_memory() -> None:
    try:
        recommended = torch.mps.recommended_max_memory()
        free, file_cache = _free_and_file_cache()
        limit = min(GPU_CEILING * recommended, max(GPU_FLOOR, torch.mps.driver_allocated_memory() + free + file_cache - GPU_MARGIN))
        torch.mps.set_per_process_memory_fraction(limit / recommended)
    except Exception:  # a guard must never stop a job
        pass


def _snap(px) -> int:
    """LTX works on 32 px blocks."""
    return max(256, min(1920, round(int(px) / 32) * 32))
