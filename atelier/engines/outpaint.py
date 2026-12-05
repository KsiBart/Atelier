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



# --- the automatic check of a try (engines/mlx_image.py runs up to TRIES and keeps the first that passes) ------------

TRIES = 3
# Tries after the first steer away from a kept border with true guidance (twice the time): the edit model often
# keeps the white border of a studio portrait. Without guidance a landscape almost always passes at once.
RETRY_GUIDANCE = 4.0
RETRY_NEGATIVE = "white borders, blank margins, empty areas, frame, letterbox, plain white background, panels, seams"
WHITE, FLAT, COPY, BREAK = 0.15, 0.35, 0.85, 40  # limits: extra near-white share, extra flat share, correlation with
# the original, colour step across the seam (0-255 RGB distance)
CHECK_SIZE = 512  # long side the check looks at


def check(out, box: tuple[int, int, int, int], faces: tuple[int, int] | None = None) -> tuple[bool, float, str]:
    """(passed, score: lower is better, what failed) for an extended picture `out` (full canvas, original at box).
    Fails on borders that stayed white or flat (more than the original has), on a near or mirrored copy of the
    original in the new area, and on more faces than the original had (faces = (original, result), when counted)."""
    import numpy as np

    cw, ch, x, y = box
    k = CHECK_SIZE / max(cw, ch)
    a = np.asarray(out.convert("RGB").resize((max(1, round(cw * k)), max(1, round(ch * k))))).astype(np.float32)
    l, t = round(x * k), round(y * k)
    r, b = a.shape[1] - l if x else a.shape[1], a.shape[0] - t if y else a.shape[0]  # the canvas is centred
    inside = np.zeros(a.shape[:2], bool)
    inside[t:b, l:r] = True
    gray = a.mean(axis=2)

    white = a.min(axis=2) >= 240
    extra_white = white[~inside].mean() - white[inside].mean()
    share = _block_mean(inside)  # 1: a block of the original, 0: of the new area
    flat = _block_std(gray) < 0.25  # no texture at all, like a copied fill (a smooth wall still has some)
    extra_flat = (flat[share == 0].mean() if (share == 0).any() else 0) - (flat[share == 1].mean() if (share == 1).any() else 0)
    copy = max(_copy_score(gray, l, t, r, b), _copy_score(gray.T, t, l, b, r))
    step = max(_seam_step(a, l, t, r, b), _seam_step(a.transpose(1, 0, 2), t, l, b, r))
    face_dup = bool(faces and faces[1] > faces[0])

    fails = [why for bad, why in ((extra_white > WHITE, "white borders"), (extra_flat > FLAT, "flat borders"),
                                  (copy > COPY, "a copy of the picture in the new area"), (step > BREAK, "a colour break at the seam"),
                                  (face_dup, "an extra face")) if bad]
    score = max(0, extra_white) + max(0, extra_flat) + max(0, copy - 0.5) + step / 100 + face_dup
    return not fails, round(float(score), 3), ", ".join(fails)


def _blocks(v, n=8):
    h, w = v.shape[0] // n * n, v.shape[1] // n * n
    return v[:h, :w].reshape(h // n, n, w // n, n)


def _block_std(v):
    return _blocks(v).std(axis=(1, 3))


def _block_mean(v):
    return _blocks(v.astype("float32")).mean(axis=(1, 3))


def _seam_step(a, l, t, r, b, n=4) -> float:
    """How much more the colour changes across a left or right seam than just inside the original: the median, row by
    row, of the distance between the n px on either side of the seam, minus that between the original's next two
    n px bands. A continuation changes no more than the picture itself does; an off-white border does."""
    import numpy as np

    def step(x0, x1):  # x0: n px band ending at the seam side, x1: the band after it
        return np.linalg.norm(a[t:b, x0:x0 + n].mean(axis=1) - a[t:b, x1:x1 + n].mean(axis=1), axis=1)

    out = []
    if l >= n:
        out.append(np.median(step(l - n, l) - step(l, l + n)))
    if a.shape[1] - r >= n:
        out.append(np.median(step(r, r - n) - step(r - n, r - 2 * n)))
    return float(max(out, default=0.0))


def _copy_score(g, l, t, r, b) -> float:
    """Highest correlation between a strip of new area left or right of the original (rows t..b) and any same-size
    window of the original or its mirror image. Only strips with structure count: smooth walls correlate anyway."""
    import numpy as np

    best, orig = 0.0, g[t:b, l:r]
    for strip in (g[t:b, max(0, l - (r - l)):l], g[t:b, r:r + (r - l)]):
        if strip.shape[1] < 8 or strip.std() < 12:
            continue
        sw, s = strip.shape[1], (strip - strip.mean()) / (strip.std() + 1e-6)
        for src in (orig, orig[:, ::-1]):
            for x0 in range(0, src.shape[1] - sw + 1, 2):
                win = src[:, x0:x0 + sw]
                best = max(best, float((s * (win - win.mean())).mean() / (win.std() + 1e-6)))
    return best
