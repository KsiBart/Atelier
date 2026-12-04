"""Extend (outpaint) a picture to a wider or taller shape: the geometry, the padded canvas and mask the image engine
paints on, and the final composite that puts the original pixels back. Pure Pillow/numpy, no model, so the server
and the tests can use it; engines/mlx_image.py runs the model in between.

The original keeps its own pixels and size: the canvas grows around it. The model paints at about 1 MP and its new
area is scaled up to the canvas; the original is pasted back over the centre, blended only in a thin band at its
inner edge (SEAM) so the seam does not show.
"""

SHAPES = {"16:9": 16 / 9, "9:16": 9 / 16, "4:3": 4 / 3, "3:4": 3 / 4, "1:1": 1.0, "21:9": 21 / 9}
CHOICES = (*SHAPES, "margin")  # "margin": the same shape, larger all round
MARGIN = 0.125  # each side grows by 1/8 of the picture's width (left, right) or height (top, bottom)
SEAM = 0.02  # blend band inside the original's edge, as a share of its shorter side
TILE = 16  # Qwen-Image latent patch, in pixels
FILL = (255, 255, 255)  # the empty borders the instruction asks the model to fill
INSTRUCTION = "Extend the scene into the empty white borders so the picture continues naturally, with the same lighting, colours and perspective. Keep everything else unchanged."


def canvas(w: int, h: int, shape: str) -> tuple[int, int, int, int]:
    """(canvas width, height, x, y of the original in it). ValueError if the picture already has that shape."""
    if shape == "margin":
        dx, dy = round(w * MARGIN), round(h * MARGIN)
        return w + 2 * dx, h + 2 * dy, dx, dy
    a = SHAPES[shape]
    cw, ch = (round(h * a), h) if w / h < a else (w, round(w / a))
    if max(cw / w, ch / h) < 1.02:
        raise ValueError(f"The picture is already {shape}")
    return cw, ch, (cw - w) // 2, (ch - h) // 2


def instruction(prompt: str = "") -> str:
    prompt = (prompt or "").strip()
    return f"{INSTRUCTION} In the new area: {prompt}" if prompt else INSTRUCTION


def seam_mask(size: tuple[int, int], box: tuple[int, int, int, int], feather: float):
    """L mask, 255 = paint: everything outside box, fading to 0 within `feather` px inside it, on the sides where the
    canvas grew (a side touching the canvas edge stays sharp)."""
    import numpy as np
    from PIL import Image

    (cw, ch), (l, t, r, b) = size, box
    xs, ys = np.arange(cw, dtype=np.float32)[None] + 0.5, np.arange(ch, dtype=np.float32)[:, None] + 0.5
    d = np.full((ch, cw), np.inf, np.float32)  # distance inside the box from a grown side; negative outside
    for grown, dist in ((l > 0, xs - l), (r < cw, r - xs), (t > 0, ys - t), (b < ch, b - ys)):
        if grown:
            d = np.minimum(d, dist)
    return Image.fromarray(((1 - np.clip(d / max(feather, 1), 0, 1)) * 255).round().astype(np.uint8), "L")


def work_canvas(src, box: tuple[int, int, int, int], size: tuple[int, int]):
    """The padded canvas at the model's working size and its mask (white = paint)."""
    from PIL import Image

    cw, ch, x, y = box
    sx, sy = size[0] / cw, size[1] / ch
    inner = (round(x * sx), round(y * sy), round((x + src.width) * sx), round((y + src.height) * sy))
    pad = Image.new("RGB", size, FILL)
    pad.paste(src.resize((inner[2] - inner[0], inner[3] - inner[1]), Image.Resampling.LANCZOS), inner[:2])
    # The model pins unpainted 16 px latent tiles to the canvas; a tile holding both picture and white border would
    # keep some white (a white line along the seam): the mask starts at the first whole tile inside the picture.
    l, t, r, b = inner
    tiles = (-(-l // TILE) * TILE if l else 0, -(-t // TILE) * TILE if t else 0,
             r // TILE * TILE if r < size[0] else r, b // TILE * TILE if b < size[1] else b)
    feather = max(TILE, SEAM * min(src.size) * sx)  # at least one tile, so the model blends across it
    return pad, seam_mask(size, tiles, feather)


def composite(src, painted, box: tuple[int, int, int, int]):
    """The painted canvas at full size with the original's own pixels over the centre (blended only in the SEAM band)."""
    from PIL import Image, ImageOps

    cw, ch, x, y = box
    out = painted.convert("RGB").resize((cw, ch), Image.Resampling.LANCZOS)
    inner = (x, y, x + src.width, y + src.height)
    keep = ImageOps.invert(seam_mask((cw, ch), inner, SEAM * min(src.size)).crop(inner))
    out.paste(src.convert("RGB"), inner[:2], keep)
    return out

