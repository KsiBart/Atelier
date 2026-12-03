"""Fit the live-preview decoder for Qwen-Image 2.1: a linear map from the 64 latent channels at each 1/16-scale
position to the 4x4 block of RGB pixels it becomes (64 -> 48, plus a bias). Nearly free to apply after every step,
and sharper than a plain colour mapping because the channels carry detail below the latent grid.

    uv run python scripts/fit_preview.py      # ~2 min, ~46 GB peak; writes atelier/engines/qwen_preview.npz

Refit when the image model or its VAE changes. Stops itself if free memory drops under 30 %.
"""

import os
import sys
import threading
import time

import mlx.core as mx
import numpy as np
import psutil

import atelier  # noqa: F401  (sets the model cache before mflux loads)
from mflux.models.common.config import ModelConfig
from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21

from atelier.engines.memory import cap_mlx

OUT = os.path.join(os.path.dirname(__file__), "..", "atelier", "engines", "qwen_preview.npz")
PROMPTS = [  # varied colour, light and texture; the last one is held out to check the fit
    "A bustling flower market at noon, bright red, yellow and purple bouquets, people in colourful clothes",
    "A foggy blue-grey harbour at dawn with fishing boats and seagulls",
    "Close-up portrait of a fictional man with freckles and green eyes, warm window light, dark background",
    "A neon-lit city street at night in the rain, pink and cyan reflections",
    "A desert canyon at sunset, orange rock, deep blue sky, a lone hiker",
    "A snowy pine forest in soft white light with a red cabin",
    "A plate of pasta with basil and tomatoes on a wooden table, top view",
]
B = 4  # pixels per latent position along each axis in the preview (latent grid is 1/16 of the image)


def watchdog():
    while True:
        v = psutil.virtual_memory()
        if v.available / v.total < 0.30:
            print(f"WATCHDOG: available {v.available / v.total:.0%}, stopping", flush=True)
            os._exit(1)
        time.sleep(0.5)


class Grab:
    latents = None

    def call_in_loop(self, t, seed, prompt, latents, config, time_steps):
        if time_steps.n + 1 == time_steps.total:
            self.latents = np.array(latents.astype(mx.float32))


def blocks(latents, image, size):
    """Rows: one per latent position. X: its 64 channels. Y: the 4x4x3 pixels of the image downscaled to size/4."""
    g = size // 16
    x = latents.reshape(g * g, 64)
    img = np.asarray(image.convert("RGB").resize((g * B, g * B)), dtype=np.float32) / 127.5 - 1
    y = img.reshape(g, B, g, B, 3).transpose(0, 2, 1, 3, 4).reshape(g * g, B * B * 3)
    return x, y


def main():
    threading.Thread(target=watchdog, daemon=True).start()
    cap_mlx()
    qwen = QwenImage21(model_config=ModelConfig.qwen_image_21_turbo())
    grab = Grab()
    qwen.callbacks.register(grab)
    xs, ys = [], []
    for i, prompt in enumerate(PROMPTS):
        result = qwen.generate_image(seed=100 + i, prompt=prompt, num_inference_steps=8, guidance=1.0, width=1024, height=1024)
        x, y = blocks(grab.latents, result.image, 1024)
        xs.append(x), ys.append(y)
        print(f"image {i + 1}/{len(PROMPTS)}", flush=True)
    train_x, train_y = np.vstack(xs[:-1]), np.vstack(ys[:-1])
    a = np.hstack([train_x, np.ones((len(train_x), 1), np.float32)])
    w, *_ = np.linalg.lstsq(a, train_y, rcond=None)
    pred = np.hstack([xs[-1], np.ones((len(xs[-1]), 1), np.float32)]) @ w
    mse = float(np.mean((np.clip(pred, -1, 1) - ys[-1]) ** 2))
    psnr = 10 * np.log10(4 / mse)  # values span 2 (-1..1)
    np.savez(OUT, weight=w[:-1].astype(np.float32), bias=w[-1].astype(np.float32), block=B)
    print(f"held-out PSNR {psnr:.1f} dB; wrote {os.path.normpath(OUT)}")


if __name__ == "__main__":
    sys.exit(main())
