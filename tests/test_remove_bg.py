"""Remove background engine with the network mocked: the mask is made at 1024² and applied at the picture's full size."""

import os
import tempfile
import types

os.environ.setdefault("ATELIER_HOME", tempfile.mkdtemp(prefix="atelier-test-"))

import torch  # noqa: E402
from PIL import Image  # noqa: E402

from atelier import config  # noqa: E402
from atelier.engines import birefnet  # noqa: E402


def fake_net(x):
    """Logits: keep the left half of whatever it is shown, drop the right half."""
    assert x.shape == (1, 3, birefnet.SIZE, birefnet.SIZE)
    out = torch.full((1, 1, *x.shape[2:]), -20.0, device=x.device)
    out[..., : x.shape[3] // 2] = 20.0
    return out


def test_cut_out_keeps_full_resolution_and_masks_the_background():
    Image.new("RGB", (3840, 2160), (200, 50, 50)).save(config.UPLOADS / "big.png")
    engine = birefnet.Engine()
    engine._net = fake_net
    job = types.SimpleNamespace(id="rbtest", params={"image": "big.png"})
    stages = []
    [out] = engine.run(job, None, lambda frac, stage="": stages.append(stage))
    with Image.open(out) as im:
        assert im.mode == "RGBA" and im.size == (3840, 2160)  # a 4K picture stays 4K
        assert im.getpixel((100, 1000)) == (200, 50, 50, 255)  # subject kept, colours untouched
        assert im.getpixel((3700, 1000))[3] == 0  # background transparent
    assert job.params["width"] == 3840 and stages[-1] == "Done"


def test_cut_out_follows_exif_rotation():
    im = Image.new("RGB", (400, 300), "white")
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90°: shown as 300×400
    im.save(config.UPLOADS / "phone.jpg", exif=exif)
    engine = birefnet.Engine()
    engine._net = fake_net
    [out] = engine.run(types.SimpleNamespace(id="rbexif", params={"image": "phone.jpg"}), None, lambda *a: None)
    with Image.open(out) as res:
        assert res.size == (300, 400)


def test_a_cut_out_given_to_an_rgb_engine_is_flattened_on_white_not_its_removed_background():
    from atelier.engines import opaque

    im = Image.new("RGB", (64, 64), (10, 120, 200))  # the harbour behind the person
    cut = birefnet.cut_out(im, Image.new("L", (64, 64), 0))  # all background
    cut.save(config.UPLOADS / "cut.png")
    assert opaque(config.UPLOADS / "cut.png").getpixel((0, 0)) == (255, 255, 255)
    im.save(config.UPLOADS / "plain.png")
    assert opaque(config.UPLOADS / "plain.png") == config.UPLOADS / "plain.png"
