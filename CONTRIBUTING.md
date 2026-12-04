# Contributing to DeNoir Studio

Thanks for helping. DeNoir Studio aims to be the easiest way to run the best open image and video models on a Mac, fully offline.

## Set up

Requirements: an Apple Silicon Mac (M1 or newer, 64 GB+ unified memory recommended for the large models), macOS 14+, [uv](https://docs.astral.sh/uv/), git.

```bash
git clone https://github.com/KsiBart/DeNoir-Studio.git
cd DeNoir-Studio
uv sync
uv run python -m atelier.app --server   # open http://127.0.0.1:7860 in a browser while you work
```

For UI work the browser is enough: edit files in `atelier/ui/` and reload. For a scratch data folder: `ATELIER_HOME=/tmp/atelier-dev`.

## Find your way

* `docs/ARCHITECTURE.md`: every file and folder, how a job runs, how to add an engine.
* `AGENTS.md`: the house rules (short).

## Good first contributions

* A new model for an existing engine: a `Model(...)` entry in `atelier/models.py`. mflux supports FLUX.2, FLUX.3, Z-Image, ERNIE-Image, Krea 2 and more.
* Image editing (Qwen-Image 2.1 Edit) as a mode of the Image screen.
* Upscaling with SeedVR2 (supported by mflux) as an action in the lightbox.
* Translations of the UI strings.

## Pull requests

1. One topic per PR. Keep the diff small.
2. `uv run pytest` passes.
3. If you touched an engine, generate once with it and attach the result or the timing.
4. If you touched the UI, attach a screenshot.
5. Update `docs/ARCHITECTURE.md` when files move or appear.

Code style: Python formatted with `ruff format` (line length 120); JavaScript is plain ES modules, two-space indent, no framework.

## Licences

DeNoir Studio's code is under the PolyForm Noncommercial License 1.0.0 (LICENSE.md); by contributing you agree your contribution is licensed the same way. Models and FaceFusion keep their own licences (NOTICE.md). Do not commit model weights.

## Conduct

Be kind, be specific, assume good intent. Features designed to deceive or to make sexual or defamatory content of real people without their consent will not be merged.
