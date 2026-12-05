"""Video (with sound) from LTX-2.5 through diffusers on the Apple GPU (PyTorch MPS).

LTX-2.5-Diffusers' default `transformer/` is the DISTILLED model. It runs on fixed sigma schedules, unguided
(guidance 1, STG and modality guidance off), as its model card says; a step count or classifier-free guidance
"quietly costs quality". Two modes, both from the model card:

  quality (default)  two-stage: 8 sigmas at half resolution, x2 latent upsample, 3-sigma refine at full resolution
  fast               one stage: 8 sigmas at full resolution

Params: prompt, negative_prompt, width, height, frames, fps, seed, fast, image (uploaded start frame: image-to-video).
The whole pipeline stays on the GPU: on 128 GB+ Macs no CPU offload is needed.

Do not add the repo's distilled LoRA: it is for the full (SFT) transformer; on the distilled one it gave dark,
blocky frames that ignored the prompt (2026-12-03).
"""

import io
import random
from pathlib import Path

import torch
from diffusers import LTX2ImageToVideoPipeline, LTX2LatentUpsamplePipeline, LTX2Pipeline
from diffusers.pipelines.ltx2.latent_upsampler import LTX2LatentUpsamplerModel
from diffusers.pipelines.ltx2.utils import DEFAULT_NEGATIVE_PROMPT, DISTILLED_SIGMA_VALUES, STAGE_2_DISTILLED_SIGMA_VALUES
from diffusers.utils import encode_video, load_image
from huggingface_hub import try_to_load_from_cache
from PIL import Image

from .. import config, crashlog
from . import GRID, MEMORY, PREVIEWS, opaque, output_path, read_ahead
from .memory import cap_torch, empty_torch_cache, free_torch_modules

# The snapshot folders the pipeline and the upsampler load (others in the repo, like diffusion_decoder, are unused).
PARTS = ("transformer", "text_encoder", "connectors", "vae", "audio_vae", "vocoder", "duration_head", "latent_upsampler")

UNGUIDED = dict(guidance_scale=1.0, audio_guidance_scale=1.0, stg_scale=0.0, audio_stg_scale=0.0,
                modality_scale=1.0, audio_modality_scale=1.0)


class Engine:
    def __init__(self):
        self._t2v = self._i2v = self._upsample = None
        self._offload = None

    def _pipes(self, repo: str, progress):
        offload = config.settings()["video_cpu_offload"]
        if self._t2v is None or offload != self._offload:
            self.unload()
            cap_torch()
            # Load from the local snapshot folder, never the repo id: given an id, diffusers downloads the whole 174 GB
            # repo, and with local_files_only it rejects a snapshot missing files we deliberately skip.
            # prompt_enhancer=None: optional component the installer doesn't download.
            index = try_to_load_from_cache(repo, "model_index.json")
            if not isinstance(index, str):
                raise RuntimeError(f"{repo} is not installed. Install it from the Models screen.")
            snapshot = Path(index).parent
            read_ahead([f for part in PARTS for f in sorted((snapshot / part).glob("*.safetensors"))], progress)
            progress(0, "Loading model · preparing the GPU")
            # `dtype`, not `torch_dtype`: diffusers 0.43 ignores the old name here and loads float32 (2x memory).
            pipe = LTX2Pipeline.from_pretrained(str(snapshot), dtype=torch.bfloat16, prompt_enhancer=None)
            # Metal has no float64; LTX computes its RoPE frequencies in float64 by default. float32 is plenty there.
            for part in (pipe.transformer, pipe.connectors):
                for module in part.modules():
                    if getattr(module, "double_precision", False):
                        module.double_precision = False
            # Decode in spatial and temporal tiles. Decoding 121 frames at 1280×704 in one piece exhausted 256 GB
            # of memory (2026-12-03); tiles keep the decoder's memory bounded at any length or size.
            pipe.vae.enable_tiling()
            pipe.vae.use_framewise_decoding = True
            upsampler = LTX2LatentUpsamplerModel.from_pretrained(str(snapshot / "latent_upsampler"), dtype=torch.bfloat16)
            if offload:  # sub-models visit the GPU only while they run: slower, far less memory
                pipe.enable_model_cpu_offload(device="mps")
            else:
                pipe.to("mps")
            self._upsample = LTX2LatentUpsamplePipeline(vae=pipe.vae, latent_upsampler=upsampler.to("mps"))
            self._t2v, self._offload = pipe, offload
            # Same weights, no second copy. dtype is required: without it from_pipe converts the SHARED modules to
            # float32 in place (66 -> 182 GB, 2026-12-03), which made video slow and ran the Mac out of memory.
            self._i2v = LTX2ImageToVideoPipeline.from_pipe(pipe, dtype=torch.bfloat16)
        return self._t2v, self._i2v, self._upsample

    def run(self, job, model, progress):
        p, d = job.params, model.defaults
        progress(0, "Loading model")
        t2v, i2v, upsample = self._pipes(model.repo, progress)
        MEMORY["ltx_video"] = torch.mps.current_allocated_memory()
        fast = bool(p.get("fast"))
        seed = int(p.get("seed") if p.get("seed") not in (None, "", -1) else random.randrange(2**31))
        fps = float(p.get("fps", d["fps"]))
        frames = (int(p.get("frames", d["frames"])) - 1) // 8 * 8 + 1  # LTX needs 8n+1 frames
        width, height = _snap(p.get("width", d["width"])), _snap(p.get("height", d["height"]))
        stages = [("", DISTILLED_SIGMA_VALUES)] if fast else [("Draft", DISTILLED_SIGMA_VALUES), ("Refine", STAGE_2_DISTILLED_SIGMA_VALUES)]
        total = sum(len(s) for _, s in stages)
        done = [0]

        def on_step(name, n):
            def cb(pipe, i, t, kwargs):
                torch.mps.synchronize()  # Metal queues work asynchronously: without this the bar races ahead of the GPU
                done[0] += 1
                progress(done[0] / total * 0.95, f"{name + ' · ' if name else ''}step {i + 1}/{n}")
                return kwargs
            return cb

        image = load_image(opaque(str(config.UPLOADS / p["image"]))) if p.get("image") else None  # a cut-out starts on white
        pipe = i2v if image is not None else t2v
        shared = dict(prompt=p["prompt"], negative_prompt=p.get("negative_prompt") or DEFAULT_NEGATIVE_PROMPT,
                      frame_rate=fps, num_frames=frames, generator=torch.Generator("mps").manual_seed(seed),
                      return_dict=False, **UNGUIDED, **({"image": image} if image is not None else {}))
        cap_torch()
        try:
            if fast:
                video, audio = pipe(width=width, height=height, sigmas=DISTILLED_SIGMA_VALUES, output_type="np",
                                    callback_on_step_end=on_step("", len(DISTILLED_SIGMA_VALUES)), **shared)
            else:
                # One generator across both stages, so stage 2 continues the noise stream (model card recipe).
                latents, audio_latents = pipe(width=width // 2, height=height // 2, sigmas=DISTILLED_SIGMA_VALUES,
                                              output_type="latent", callback_on_step_end=on_step("Draft", len(DISTILLED_SIGMA_VALUES)), **shared)
                draft_preview(job, pipe, latents)  # before "Upscaling": the Video screen asks for it once the draft is done
                progress(done[0] / total * 0.95, "Upscaling")
                latents = upsample(latents=latents, output_type="latent", return_dict=False)[0]
                video, audio = pipe(latents=latents, audio_latents=audio_latents, sigmas=STAGE_2_DISTILLED_SIGMA_VALUES,
                                    noise_scale=STAGE_2_DISTILLED_SIGMA_VALUES[0], output_type="np",
                                    callback_on_step_end=on_step("Refine", len(STAGE_2_DISTILLED_SIGMA_VALUES)), **shared)
        except RuntimeError as e:
            if "out of memory" not in str(e):
                raise
            raise RuntimeError("Not enough memory for this video. Try fewer seconds, a smaller shape, or Fast mode.") from None
        finally:
            empty_torch_cache()  # give the activations back so the next job (or another app) gets the memory
            MEMORY["ltx_video"] = torch.mps.current_allocated_memory()
        progress(0.97, "Encoding video")
        out = output_path(job, "mp4")
        encode_video(video[0], fps=fps, output_path=str(out), audio=audio[0].float().cpu(),
                     audio_sample_rate=t2v.vocoder.config.output_sampling_rate)
        job.params["seed"] = seed
        return [out]

    def unload(self):
        pipes = [p for p in (self._t2v, self._upsample) if p is not None]  # _i2v shares _t2v's modules
        self._t2v = self._i2v = self._upsample = None
        MEMORY.pop("ltx_video", None)
        free_torch_modules(m for p in pipes for m in p.components.values() if isinstance(m, torch.nn.Module))
        import gc

        gc.collect()
        empty_torch_cache()


def draft_preview(job, pipe, latents) -> None:
    """The draft's first frame (half size) as a JPEG in PREVIEWS, shown on the Video screen while the clip is upscaled
    and refined. One latent frame through the VAE: a second or so. A preview must never fail the job."""
    try:
        vae = pipe.vae
        first = latents[:, :, :1].to(vae.dtype)  # [B, C, F, H, W], denormalized (output_type="latent")
        t = torch.zeros(first.shape[0], device=first.device, dtype=first.dtype) if vae.config.timestep_conditioning else None
        with torch.inference_mode():
            frame = vae.decode(first, t, return_dict=False)[0]  # [B, 3, F, H, W] in -1..1
        px = ((frame[0, :, 0].float().clamp(-1, 1) + 1) * 127.5).round().to(torch.uint8).permute(1, 2, 0).cpu().numpy()
        buf = io.BytesIO()
        Image.fromarray(px).save(buf, "JPEG", quality=82)
        PREVIEWS[job.id] = buf.getvalue()
    except Exception:  # noqa: BLE001
        crashlog.log.warning("video draft preview failed", exc_info=True)


def _snap(px) -> int:
    """64 px blocks: quality mode drafts at half size, and LTX needs multiples of 32 there."""
    step, lo, hi = GRID["ltx_video"]
    return max(lo, min(hi, round(int(px) / step) * step))
