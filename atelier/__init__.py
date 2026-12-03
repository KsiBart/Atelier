"""Atelier. Importing the package sets up its folders first, so every library sees the right model cache."""

from . import config  # noqa: F401  (sets HF_HUB_CACHE before huggingface_hub, mflux or diffusers are imported)
