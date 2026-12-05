# AGENTS.md

Guide for AI coding agents (and humans in a hurry) working on DeNoir Studio.

## What this is

A local macOS app for Apple Silicon: image generation, video generation and face swap with open models. Python backend (FastAPI + one job queue), a no-build HTML/JS UI in a pywebview window. No cloud, no accounts, no telemetry.

Feature requests and their status: `docs/BACKLOG.md` (keep it current when you finish one). Read `docs/ARCHITECTURE.md` first: it maps every file and folder, in the repo and in the data folder. Then `docs/STATUS.md`: what works (with measurements), open items, and the hard-won lessons about GPU memory.

## Run

```bash
uv sync                                  # Python 3.13 env in .venv
uv run atelier                           # the app (native window)
uv run python -m atelier.app --server    # server only, UI at http://127.0.0.1:7860
uv run pytest                            # tests, no models needed
./scripts/build_app.sh                   # dist/DeNoir Studio.app
```

Data (models, outputs) goes to `$ATELIER_HOME`, else `/Volumes/AI/Atelier`, else `~/Library/Application Support/Atelier`. Set `ATELIER_HOME=/tmp/atelier-dev` to work against an empty folder.

The product is **DeNoir Studio**. Its name, logo, bundle id and folder names come only from `atelier/ui/brand/brand.json`: never type the product name in code, and never use the old name **Atelier** in anything new: names, IDs, SKUs, App Store fields, anything users or Apple see (owner, 2026-12-04). Atelier survives only inside: the Python package, env vars (`ATELIER_HOME`) and the Bonjour type `_atelier._tcp`.

## Rules

- Every change to what a screen looks like or how it behaves also updates the design canvas (Claude Design artifact 0a2927e9-91cf-4daf-a283-08ee24ec000a, backup ~/Documents/atelier-design): the matching "Current ·" boards are recaptured with tools/mac-capture/ (owner, 2026-12-05: "everything need to be up-to-date"). Only one agent publishes to the canvas at a time; when another is publishing, leave a note in ~/Documents/atelier-design/PENDING-CANVAS.md instead.

- **Keep layers apart.** UI → `server.py` (HTTP) → `jobs.py` → `engines/*`. Engines never import the server; the UI never assumes an engine.
- **One engine per file**, loaded lazily through `engines.ENGINES`. A heavy import (torch, mlx) belongs inside the engine module, never at the top of `server.py`, `jobs.py` or `models.py`.
- **Models are data.** New models are `Model(...)` entries in `atelier/models.py`, not new code paths, unless they need a new engine.
- **Report progress** through the `progress(fraction, stage)` callback and let `Cancelled` propagate. Kill subprocesses on any exception (see `engines/facefusion.py`).
- **Outputs only through `engines.output_path()`**, inputs only from `config.UPLOADS`. Never accept a path from the client.
- **This Mac only, unless the owner shares.** The server binds to 127.0.0.1; Settings → Network → Share on local network (off by default) binds every interface. Other devices then pass `server.LanGuard`: only the routes in `_lan_allowed`, plus the access key when one is set. Never widen that list to settings, updates, the Hugging Face sign-in or anything that acts on the Mac, and add no other network-facing option.
- **No build step for the UI.** Plain ES modules, `h()` from `ui.js`. Colours and spacing come from the CSS variables at the top of `style.css`.
- **Do not weaken FaceFusion's content filter** or add features meant to make non-consensual images of real people.
- **No new dependency** for something a few lines can do. Pin engine libraries (`mflux`, `diffusers`) exactly: their APIs move fast.
- Update `docs/ARCHITECTURE.md` when you add or move a file.

## Tests

`tests/` uses a fake engine and a temporary `ATELIER_HOME`, so it runs in seconds without models. Add a test for any new route or queue behaviour. Engines are checked by hand: generate once with each model you touched and say so in the PR.
