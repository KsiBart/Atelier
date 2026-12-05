"""Remove background: BiRefNet (MIT) through PyTorch on the Apple GPU (MPS). The network is in birefnet_arch.py.

A job's params: image (an upload: usually a result copied with POST /api/jobs/<id>/use). The model sees the picture
at SIZE×SIZE (what it was trained on); its mask is scaled back to the picture's own size and becomes the alpha of a
full-resolution PNG, so a 4K picture keeps every pixel and only the mask edge is interpolated.
"""

import numpy as np
import torch
from huggingface_hub import try_to_load_from_cache
from PIL import Image, ImageOps
from safetensors.torch import load_file

from .. import config
from ..models import installed_revision
from . import MEMORY, output_path
from .memory import cap_torch, empty_torch_cache

SIZE = 1024
MEAN, STD = (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"


def cut_out(im: Image.Image, mask: Image.Image) -> Image.Image:
    """The picture (RGB, any size) with `mask` (L, any size) scaled to it as its alpha channel."""
    out = im.convert("RGB")
    out.putalpha(mask.convert("L").resize(out.size, Image.Resampling.BILINEAR))
    return out


class Engine:
    def __init__(self):
        self._net = None

    def _load(self, model):
        # by the installed commit: the installer downloads by revision and writes no refs/main
        weights = try_to_load_from_cache(model.repo, "model.safetensors", revision=installed_revision(model))
        if not isinstance(weights, str):
            raise RuntimeError(f"{model.name} is not installed. Install it from the Models screen.")
        from .birefnet_arch import BiRefNet

        net = BiRefNet()
        net.load_state_dict({k: v.float() for k, v in load_file(weights).items()})
        self._net = net.eval().to(DEVICE)

    def mask(self, im: Image.Image) -> Image.Image:
        """The subject's mask at SIZE×SIZE (L: 255 = keep)."""
        x = np.asarray(im.convert("RGB").resize((SIZE, SIZE), Image.Resampling.BILINEAR), dtype=np.float32) / 255
        x = torch.from_numpy((x - MEAN) / STD).permute(2, 0, 1)[None].float().to(DEVICE)
        with torch.inference_mode():
            pred = self._net(x).sigmoid()[0, 0].float().cpu().numpy()
        return Image.fromarray((pred * 255).round().astype(np.uint8), "L")

    def run(self, job, model, progress):
        src = config.UPLOADS / job.params["image"]
        with Image.open(src) as f:
            im = ImageOps.exif_transpose(f).convert("RGB")
        progress(0.05, "Loading the background remover")
        cap_torch()  # before loading and before every job (engines/memory.py)
        if self._net is None:
            self._load(model)
        progress(0.3, "Finding the subject")
        try:
            mask = self.mask(im)
        finally:
            if DEVICE == "mps":
                empty_torch_cache()
                MEMORY["birefnet"] = torch.mps.current_allocated_memory()
        progress(0.8, f"Cutting out {im.width}×{im.height}")
        out = output_path(job, "png")
        cut_out(im, mask).save(out)
        job.params["width"], job.params["height"] = im.size
        progress(1.0, "Done")
        return [out]

    def unload(self):
        self._net = None
        MEMORY.pop("birefnet", None)
        import gc

        gc.collect()
        if DEVICE == "mps":
            empty_torch_cache()
