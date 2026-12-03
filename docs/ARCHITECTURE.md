# Architecture

Atelier is one Python process with three layers. The UI never talks to a model directly; it talks to a small local API, and the API hands work to a single job queue that runs engines.

```
 ┌──────────── native window (pywebview / WebKit) ────────────┐
 │  atelier/ui  — HTML + CSS + ES modules, no build step       │
 └───────────────▲──────────────────────────┬─────────────────┘
                 │ websocket /api/events     │ REST /api/*
 ┌───────────────┴──────────────────────────▼─────────────────┐
 │  atelier/server.py   FastAPI on 127.0.0.1 (random port)     │
 │  atelier/jobs.py     one worker thread, one job at a time   │
 │  atelier/models.py   catalog + Hugging Face downloader      │
 │  atelier/monitor.py  GPU / RAM / CPU / disk, no sudo        │
 └───────────────┬────────────────────────────────────────────┘
                 │ engines.get(name).run(job, model, progress)
 ┌───────────────▼────────────────────────────────────────────┐
 │  engines/mlx_image.py   mflux (MLX)       Qwen-Image 2.1    │
 │  engines/ltx_video.py   diffusers (MPS)   LTX-2.5           │
 │  engines/facefusion.py  FaceFusion subprocess (own venv)    │
 └────────────────────────────────────────────────────────────┘
```

## Where things live

### Source (this repository)

| Path | What it does |
|---|---|
| `atelier/app.py` | Entry point. Starts the server on a free loopback port, opens the window. `--server` runs the server alone on :7860. |
| `atelier/config.py` | Picks the home folder and the folders inside it. Sets `HF_HUB_CACHE` so every download lands there. User settings. |
| `atelier/server.py` | The whole HTTP/websocket API (the list of routes is in its docstring). Validates uploads and requests. |
| `atelier/jobs.py` | `Job` record and `Queue`: submit, cancel, delete, history in `jobs.jsonl`, events to the UI. |
| `atelier/models.py` | `CATALOG` of models, install state, the downloader (keeps only the weight shards a repo's index uses). |
| `atelier/monitor.py` | Snapshot of machine stats, read once a second by the websocket. |
| `atelier/engines/__init__.py` | Engine registry, lazy loading, `output_path()`. |
| `atelier/engines/*.py` | One file per engine. |
| `atelier/ui/index.html`, `style.css` | Shell and design tokens (colours, radius, fonts at the top of the CSS). |
| `atelier/ui/js/store.js` | App state, API calls, websocket. |
| `atelier/ui/js/ui.js` | DOM helpers: `h()`, drop zones, sliders, lightbox, toast. |
| `atelier/ui/js/views/*.js` | One file per screen. `studio.js` is the shared create layout. |
| `atelier/ui/assets/` | App icon (SVG). |
| `scripts/` | Build the macOS `.app`, render icons and marketing images. |
| `marketing/` | Icon renders, banner, screenshots for the README and releases. |
| `tests/` | API and queue tests that run without any model. |

### Data (outside the repository)

Everything heavy lives in the **home folder**: `$ATELIER_HOME`, else `/Volumes/AI/Atelier` when that drive is mounted, else `~/Library/Application Support/Atelier`.

| Path | Contents |
|---|---|
| `models/hf/` | Hugging Face cache: all model weights. |
| `models/<id>.installed` | Marker written when a model finished downloading. |
| `engines/facefusion/` | FaceFusion checkout, its `.venv` and its ONNX models (`.assets/`). |
| `outputs/YYYY-MM-DD/` | Results, named `<job id>[-n].png|mp4`. |
| `uploads/` | Files dropped into the app (renamed to random ids). |
| `jobs.jsonl` | Finished-job history, one JSON object per line. |
| `settings.json` | User settings. |
| `logs/` | Tracebacks of failed jobs, FaceFusion run logs. |

## How a job runs

1. The UI uploads any input files (`PUT /api/uploads/<name>`) and gets stored names back.
2. `POST /api/jobs {kind, model, params}`: the server checks the model is installed and the uploads exist, then queues it.
3. The worker thread picks it up and calls `engines.get(model.engine).run(job, model, progress)`.
4. The engine calls `progress(fraction, stage)` as it works. Each call is pushed to the UI over the websocket; if the user pressed Cancel, that call raises `Cancelled`, which unwinds the engine.
5. The engine returns output paths; the job is marked done and appended to `jobs.jsonl`.

Only one job runs at a time on purpose: the GPU and unified memory are shared, and two large models at once would only slow both down.

## Memory

With `keep_models_loaded` on (the default), an engine keeps its weights after a job so the next one starts at once. Measured on an M5 Ultra: Qwen-Image 2.1 needs ~46 GB, LTX-2.5 ~70-90 GB in bf16. Turn the setting off on smaller Macs: then a different engine unloads the previous one first.

## Adding an engine

1. Create `atelier/engines/<name>.py` with a class `Engine` that has `run(job, model, progress) -> list[Path]` and `unload()`. Write outputs with `engines.output_path(job, suffix, index)`.
2. Register it in `ENGINES` in `atelier/engines/__init__.py`.
3. Add `Model(...)` entries to `CATALOG` in `atelier/models.py` with `engine="<name>"`, a `kind`, the Hugging Face `repo` and UI `defaults`.
4. If it is a new `kind`, add a view in `atelier/ui/js/views/` and a nav link in `index.html`.

## Security

* The server binds to `127.0.0.1` only. Nothing is reachable from the network.
* Upload names are replaced by random ids; job params can only point at files inside `uploads/`.
* No telemetry. The only network traffic is model downloads you start from the Models screen.
* FaceFusion runs unmodified, including its content filter.
