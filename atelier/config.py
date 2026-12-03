"""Where Atelier keeps things, and the user's settings.

Two folders, both changeable in Settings (applied after a restart):
  models folder  weights (hf/), engines (engines/facefusion) and install markers. Large: put it on a fast drive.
  data folder    outputs/, uploads/, jobs.jsonl, logs/.

Settings themselves always live on the internal disk, in APP_DIR/settings.json, so they survive a folder change
or an unplugged drive. Folder resolution, first match wins:
  1. $ATELIER_HOME (both folders under it: <home>/models and <home>)  — for tests and dev
  2. the folders saved in settings
  3. /Volumes/AI/Atelier when a drive named AI is mounted
  4. ~/Library/Application Support/Atelier
"""

import json
import os
from pathlib import Path

APP_DIR = Path(os.environ["ATELIER_HOME"]).expanduser() if os.environ.get("ATELIER_HOME") else Path.home() / "Library/Application Support/Atelier"
SETTINGS_FILE = APP_DIR / "settings.json"

DEFAULT_SETTINGS = {
    # storage (restart)
    "models_dir": "",  # "" = automatic, see above
    "data_dir": "",
    # performance
    "keep_models_loaded": True,  # keep weights in memory between jobs; off frees memory when switching engines
    "image_precision": "bf16",  # bf16 | 8 | 4 : MLX quantization of the image transformer, smaller = less memory
    "video_cpu_offload": False,  # move idle video sub-models to CPU memory; for Macs under 128 GB
    "face_swap_execution": "coreml",  # coreml (Neural Engine + GPU) | cpu
    "face_swap_model": "hyperswap_1a_256",
    # app
    "theme": "system",  # system | dark | light
    "start_view": "image",
    "monitor_layout": "graphs",  # graphs | dashboard
    "port": 0,  # 0 = a free port each launch (restart)
}

CHOICES = {
    "image_precision": ["bf16", "8", "4"],
    "face_swap_execution": ["coreml", "cpu"],
    "face_swap_model": [
        "hyperswap_1a_256", "hyperswap_1b_256", "hyperswap_1c_256", "inswapper_128", "inswapper_128_fp16",
        "simswap_unofficial_512", "simswap_256", "ghost_3_256", "uniface_256", "blendswap_256",
    ],  # fmt: skip
    "theme": ["system", "dark", "light"],
    "start_view": ["image", "video", "faceswap", "gallery", "monitor"],
    "monitor_layout": ["graphs", "dashboard"],
}
RESTART_KEYS = {"models_dir", "data_dir", "port"}


def settings() -> dict:
    try:
        return DEFAULT_SETTINGS | json.loads(SETTINGS_FILE.read_text())
    except (OSError, ValueError):
        return dict(DEFAULT_SETTINGS)


def save_settings(values: dict) -> dict:
    """Validate and store. Raises ValueError with a message the UI can show."""
    clean = {}
    for key, value in values.items():
        if key not in DEFAULT_SETTINGS:
            continue
        default = DEFAULT_SETTINGS[key]
        if key in CHOICES and value not in CHOICES[key]:
            raise ValueError(f"{key}: must be one of {', '.join(CHOICES[key])}")
        if isinstance(default, bool):
            value = bool(value)
        elif key == "port":
            value = int(value)
            if value and not 1024 <= value <= 65535:
                raise ValueError("port: use 0 (automatic) or 1024-65535")
        elif key.endswith("_dir") and value:
            path = Path(value).expanduser()
            if not path.is_absolute():
                raise ValueError(f"{key}: use a full path")
            path.mkdir(parents=True, exist_ok=True)  # raises if the drive is read-only or missing
            if not os.access(path, os.W_OK):
                raise ValueError(f"{key}: folder is not writable")
            value = str(path)
        clean[key] = value
    merged = settings() | clean
    APP_DIR.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(merged, indent=2))
    return merged


def _auto_home() -> Path:
    if Path("/Volumes/AI").is_dir():
        return Path("/Volumes/AI/Atelier")
    return APP_DIR


def _resolve() -> tuple[Path, Path]:
    if env := os.environ.get("ATELIER_HOME"):
        home = Path(env).expanduser()
        return home / "models", home
    s = settings()
    home = _auto_home()
    return (
        Path(s["models_dir"]) if s["models_dir"] else home / "models",
        Path(s["data_dir"]) if s["data_dir"] else home,
    )


MODELS, HOME = _resolve()  # HOME is the data folder
STORAGE_WARNING = ""
try:
    for _d in (MODELS / "hf", MODELS / "engines", HOME / "outputs", HOME / "uploads", HOME / "logs"):
        _d.mkdir(parents=True, exist_ok=True)
except OSError as e:  # e.g. the external drive is unplugged: start anyway on the internal disk and say so in the UI
    STORAGE_WARNING = f"Could not use {_d} ({e.strerror}). Using {APP_DIR} until the folder is back."
    MODELS, HOME = APP_DIR / "models", APP_DIR
    for _d in (MODELS / "hf", MODELS / "engines", HOME / "outputs", HOME / "uploads", HOME / "logs"):
        _d.mkdir(parents=True, exist_ok=True)

HF_CACHE = MODELS / "hf"
ENGINES = MODELS / "engines"
OUTPUTS = HOME / "outputs"
UPLOADS = HOME / "uploads"
LOGS = HOME / "logs"
JOBS_FILE = HOME / "jobs.jsonl"

# Every Hugging Face download (mflux, diffusers, our own) lands in the models folder. Set before those libraries import.
os.environ["HF_HUB_CACHE"] = str(HF_CACHE)


def paths() -> dict:
    return {"models": str(MODELS), "data": str(HOME), "settings": str(SETTINGS_FILE), "logs": str(LOGS), "warning": STORAGE_WARNING}
