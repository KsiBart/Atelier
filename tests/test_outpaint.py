"""Extend (outpaint): canvas geometry, the mask and the composite. Pure Pillow/numpy, no model."""

import numpy as np
import pytest
from PIL import Image

from atelier.engines import outpaint


@pytest.mark.parametrize(
    "size, shape, box",
    [
        ((1600, 900), "9:16", (1600, 2844, 0, 972)),  # landscape to portrait: taller, centred
        ((900, 1600), "16:9", (2844, 1600, 972, 0)),  # portrait to landscape: wider
        ((1000, 1000), "21:9", (2333, 1000, 666, 0)),
        ((1200, 800), "margin", (1500, 1000, 150, 100)),  # 1/8 more on every side
    ],
)
def test_canvas(size, shape, box):
    assert outpaint.canvas(*size, shape) == box


def test_canvas_refuses_a_picture_already_that_shape():
    with pytest.raises(ValueError):
        outpaint.canvas(1600, 900, "16:9")


def test_mask_paints_only_the_new_area_with_a_soft_seam_on_grown_sides():
    m = np.asarray(outpaint.seam_mask((100, 200), (0, 50, 100, 150), 10))
    assert (m[:50] == 255).all() and (m[150:] == 255).all()  # new area: paint
    assert (m[60:140] == 0).all()  # inside, past the band: keep
    assert 0 < m[55, 50] < 255  # the band fades
    assert m[100, 0] == 0 and m[100, 99] == 0  # left/right touch the canvas edge: no band there


def test_work_canvas_and_composite_keep_the_original_exact_outside_the_seam():
    rng = np.random.default_rng(1)
    src = Image.fromarray(rng.integers(0, 255, (900, 1600, 3), dtype=np.uint8))
    box = outpaint.canvas(*src.size, "9:16")
    pad, mask = outpaint.work_canvas(src, box, (768, 1376))
    assert pad.size == mask.size == (768, 1376)
    assert pad.getpixel((5, 5)) == outpaint.FILL and mask.getpixel((5, 5)) == 255 and mask.getpixel((384, 688)) == 0
    out = np.asarray(outpaint.composite(src, Image.new("RGB", (768, 1376), "green"), box))
    assert out.shape == (box[1], box[0], 3)
    x, y, band = box[2], box[3], int(outpaint.SEAM * 900) + 1
    assert (out[y + band : y + 900 - band, x:] == np.asarray(src)[band:-band]).all()
    assert (out[: y - 1] == (0, 128, 0)).all()


def test_mask_paints_every_latent_tile_that_holds_border():
    src = Image.new("RGB", (1360, 768))
    pad, mask = outpaint.work_canvas(src, outpaint.canvas(1360, 768, "9:16"), (768, 1376))
    m = np.asarray(mask).reshape(1376 // 16, 16, 768 // 16, 16).min(axis=(1, 3))
    white = (np.asarray(pad) == 255).all(axis=2).reshape(1376 // 16, 16, 768 // 16, 16).any(axis=(1, 3))
    assert (m[white] == 255).all()


def _scene(w, h, seed=0):
    """A textured, non-repeating picture: smooth noise at several scales."""
    rng = np.random.default_rng(seed)
    a = sum(np.asarray(Image.fromarray(rng.integers(0, 255, (h // s + 1, w // s + 1, 3), dtype=np.uint8)).resize((w, h), Image.BICUBIC), np.float32) / 3 for s in (16, 32, 64))
    return Image.fromarray(a.clip(0, 255).astype(np.uint8))


def _extended(src, shape, fill):
    """src on a canvas for `shape`, the new area filled by fill(canvas array, x, y)."""
    box = outpaint.canvas(*src.size, shape)
    a = fill(np.zeros((box[1], box[0], 3), np.uint8), box)
    out = Image.fromarray(a)
    out.paste(src, box[2:])
    return out, box


def test_check_passes_a_natural_continuation():
    big = _scene(1600, 900, seed=3)  # the "scene": the original is its middle, the extension the rest
    src = big.crop((450, 0, 1150, 900))
    out, box = _extended(src, "16:9", lambda a, b: np.asarray(big.resize((b[0], b[1]))))
    out.paste(src, box[2:])
    ok, score, why = outpaint.check(out, box)
    assert ok, why


def test_check_rejects_white_and_flat_borders():
    src = _scene(700, 900)
    white, box = _extended(src, "16:9", lambda a, b: a + 255)
    assert outpaint.check(white, box)[2].startswith("white borders")
    grey, box = _extended(src, "16:9", lambda a, b: a + 128)
    ok, _, why = outpaint.check(grey, box)
    assert not ok and "flat" in why


def test_check_rejects_a_mirrored_or_repeated_copy():
    src = _scene(700, 900, seed=5)
    s = np.asarray(src)

    def mirror(a, b):
        x = b[2]
        a[:, :x] = s[:, :x][:, ::-1]
        a[:, x + 700 :] = s[:, -(b[0] - x - 700) :][:, ::-1]
        return a

    def repeat(a, b):
        x = b[2]
        a[:, :x] = s[:, -x:]
        a[:, x + 700 :] = s[:, : b[0] - x - 700]
        return a

    for fill in (mirror, repeat):
        out, box = _extended(src, "16:9", fill)
        ok, _, why = outpaint.check(out, box)
        assert not ok and "copy" in why, fill.__name__


def test_check_rejects_an_extra_face_and_scores_the_worst_highest():
    big = _scene(1600, 900, seed=3)
    src = big.crop((450, 0, 1150, 900))
    good, box = _extended(src, "16:9", lambda a, b: np.asarray(big.resize((b[0], b[1]))))
    good.paste(src, box[2:])
    assert outpaint.check(good, box, faces=(1, 2))[2] == "an extra face"
    white, _ = _extended(src, "16:9", lambda a, b: a + 255)
    assert outpaint.check(white, box)[1] > outpaint.check(good, box)[1]


def test_check_rejects_an_off_white_border_that_is_not_pure_white():
    src = Image.new("RGB", (700, 900), (120, 110, 100))  # a plain grey-brown backdrop, like a studio portrait
    src.paste((30, 30, 60), (200, 500, 500, 900))  # a dark sweater
    paper, box = _extended(src, "16:9", lambda a, b: a + np.array([232, 228, 222], np.uint8))  # off-white, below WHITE's 240
    ok, _, why = outpaint.check(paper, box)
    assert not ok and "colour break" in why
    plain, box = _extended(src, "16:9", lambda a, b: a + np.array([120, 110, 100], np.uint8))  # the backdrop continues
    assert "colour break" not in outpaint.check(plain, box)[2]
