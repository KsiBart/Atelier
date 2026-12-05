"""The Video screen's draft preview: the draft's first frame as a JPEG, and a failure never stops the job. No models."""

import io
import os
import tempfile
import types

os.environ.setdefault("ATELIER_HOME", tempfile.mkdtemp(prefix="atelier-test-"))

import torch  # noqa: E402
from PIL import Image  # noqa: E402

from atelier.engines import PREVIEWS, ltx_video  # noqa: E402


class FakeVae:
    dtype = torch.float32

    def __init__(self, conditioned=True, fail=False):
        self.config = types.SimpleNamespace(timestep_conditioning=conditioned)
        self.fail, self.seen = fail, None

    def decode(self, latents, timestep, return_dict=False):
        if self.fail:
            raise RuntimeError("decode failed")
        self.seen = (tuple(latents.shape), timestep)
        b, _, f, h, w = latents.shape
        frame = torch.full((b, 3, f, h * 32, w * 32), -1.0)
        frame[:, 0] = 1.0  # red
        return (frame,)


def test_draft_preview_is_the_first_frame_as_jpeg():
    job, vae = types.SimpleNamespace(id="vid1"), FakeVae()
    ltx_video.draft_preview(job, types.SimpleNamespace(vae=vae), torch.zeros(1, 128, 4, 11, 20))
    shape, t = vae.seen
    assert shape == (1, 128, 1, 11, 20)  # one latent frame only
    assert t is not None and float(t[0]) == 0.0
    img = Image.open(io.BytesIO(PREVIEWS.pop("vid1")))
    assert img.format == "JPEG" and img.size == (640, 352)
    r, g, b = img.getpixel((320, 176))
    assert r > 200 and g < 50 and b < 50


def test_draft_preview_without_timestep_conditioning():
    vae = FakeVae(conditioned=False)
    ltx_video.draft_preview(types.SimpleNamespace(id="vid2"), types.SimpleNamespace(vae=vae), torch.zeros(1, 128, 2, 4, 4))
    assert vae.seen[1] is None and PREVIEWS.pop("vid2")


def test_draft_preview_failure_does_not_raise():
    ltx_video.draft_preview(types.SimpleNamespace(id="vid3"), types.SimpleNamespace(vae=FakeVae(fail=True)), torch.zeros(1, 128, 2, 4, 4))
    assert "vid3" not in PREVIEWS
