"""Where Atelier keeps its data. Everything heavy (models, engines, outputs) lives under one home folder.

Home folder, first match wins:
  1. $ATELIER_HOME
  2. /Volumes/AI/Atelier, if that drive is mounted (the author's external AI drive)
  3. ~/Library/Application Support/Atelier
"""

import json
import os
from pathlib import Path


def _home() -> Path:
    if env := os.environ.get("ATELIER_HOME"):
        return Path(env).expanduser()
    if Path("/Volumes/AI").is_dir():
        return Path("/Volumes/AI/Atelier")
    return Path.home() / "Library/Application Support/Atelier"


HOME = _home()
MODELS = HOME / "models"
HF_CACHE = MODELS / "hf"
ENGINES = HOME / "engines"
OUTPUTS = HOME / "outputs"
UPLOADS = HOME / "uploads"
LOGS = HOME / "logs"
JOBS_FILE = HOME / "jobs.jsonl"
SETTINGS_FILE = HOME / "settings.json"

for _d in (HF_CACHE, ENGINES, OUTPUTS, UPLOADS, LOGS):
    _d.mkdir(parents=True, exist_ok=True)

# Every Hugging Face download (mflux, diffusers, our own) lands on the Atelier drive. Set before those libraries import.
os.environ.setdefault("HF_HUB_CACHE", str(HF_CACHE))

DEFAULT_SETTINGS = {
    "keep_models_loaded": True,  # 256 GB machines can keep image + video models resident between jobs
    "face_swap_execution": "coreml",
}


def settings() -> dict:
    try:
        return DEFAULT_SETTINGS | json.loads(SETTINGS_FILE.read_text())
    except (OSError, ValueError):
        return dict(DEFAULT_SETTINGS)


def save_settings(values: dict) -> dict:
    merged = settings() | {k: v for k, v in values.items() if k in DEFAULT_SETTINGS}
    SETTINGS_FILE.write_text(json.dumps(merged, indent=2))
    return merged
