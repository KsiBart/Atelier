"""Where Atelier keeps things, and the user's settings.

Two folders, both changeable in Settings (applied after a restart):
  models folder  weights (hf/), engines (engines/facefusion) and install markers. Large: put it on a fast drive.
  data folder    outputs/, uploads/, jobs.jsonl, logs/.

Settings themselves always live on the internal disk, in APP_DIR/settings.json, so they survive a folder change
or an unplugged drive. Folder resolution, first match wins:
  1. $ATELIER_HOME (both folders under it: <home>/models and <home>)  — for tests and dev
  2. the folders saved in settings
  3. /Volumes/AI/<APP_NAME> when a drive named AI is mounted
  4. ~/Library/Application Support/<APP_NAME>

APP_NAME comes from the package name in pyproject.toml ("atelier" -> "Atelier"), so a renamed copy of the app keeps
its own settings, results and history. The automatic models folder is the same for every copy (<Atelier>/models):
weights are large and identical.
"""

import json
import os
import tomllib
from pathlib import Path


def app_name(package: str) -> str:
    return "-".join(w.capitalize() for w in package.split("-"))  # "atelier-uncensored" -> "Atelier-Uncensored"


def auto_folder(name: str) -> Path:
    """Where a folder named `name` goes when the user did not choose one."""
    return Path("/Volumes/AI") / name if Path("/Volumes/AI").is_dir() else Path.home() / "Library/Application Support" / name


try:
    APP_PKG = tomllib.loads((Path(__file__).parent.parent / "pyproject.toml").read_text())["project"]["name"]  # the distribution name, e.g. "atelier"
    APP_NAME = app_name(APP_PKG)  # "atelier-uncensored" -> "Atelier-Uncensored"
except (OSError, KeyError, tomllib.TOMLDecodeError):
    APP_PKG, APP_NAME = "atelier", "Atelier"
# The brand (shown name, logo, repo) lives in one file, ui/brand/brand.json. APP_NAME above is the codename: it names
# folders and stays put when the brand changes, so a rename never moves anyone's data.
BRAND = json.loads((Path(__file__).parent / "ui/brand/brand.json").read_text())
DISPLAY_NAME = BRAND["name"]
APP_DIR = Path(os.environ["ATELIER_HOME"]).expanduser() if os.environ.get("ATELIER_HOME") else Path.home() / "Library/Application Support" / APP_NAME
SETTINGS_FILE = APP_DIR / "settings.json"
APP_DIR.mkdir(parents=True, exist_ok=True)  # app.py writes server.json here at start, before any setting is saved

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
    "parallel_jobs": 1,  # how many jobs may run at once (never two on the same engine); 1 = a strict queue
    # app
    "theme": "system",  # system | dark | light
    "start_view": "image",
    "monitor_layout": "graphs",  # graphs | dashboard
    "port": 0,  # 0 = the first free port from 7860 (restart)
    # network: off = this Mac only. On = also reachable on the Wi-Fi (the iOS app); restart
    "share_on_network": False,
    "access_key": "",  # "" = none. Other devices must send it (Authorization: Bearer <key> or ?key=); this Mac never
    # updates
    "check_updates": True,  # look for a new Atelier release on GitHub at launch and every 6 h (no download until asked)
    "check_model_updates": True,  # look for new weights of installed models and new releases from model publishers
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
RESTART_KEYS = {"models_dir", "data_dir", "port", "share_on_network"}


# --- hardware tier: the defaults are the best quality this Mac can hold -------------------------------------
# Unified memory decides what fits. Measured peaks: Qwen-Image 2.1 bf16 ~46 GB, LTX-2.5 bf16 ~90 GB.
TIERS = [  # (name, min GB of unified memory, recommended settings)
    ("Ultra", 192, {"image_precision": "bf16", "keep_models_loaded": True, "video_cpu_offload": False}),
    ("Pro", 96, {"image_precision": "bf16", "keep_models_loaded": False, "video_cpu_offload": False}),
    ("Plus", 48, {"image_precision": "8", "keep_models_loaded": False, "video_cpu_offload": True}),
    ("Base", 0, {"image_precision": "4", "keep_models_loaded": False, "video_cpu_offload": True}),
]


def _sysctl(name: str) -> str:
    import subprocess

    try:
        return subprocess.run(["sysctl", "-n", name], capture_output=True, text=True, timeout=2).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ""


def _detect_tier() -> dict:
    ram_gb = round(int(_sysctl("hw.memsize") or 0) / 2**30)
    name, _, recommended = next(t for t in TIERS if ram_gb >= t[1])
    return {"name": name, "chip": _sysctl("machdep.cpu.brand_string") or "Unknown chip", "ram_gb": ram_gb, "recommended": recommended}


TIER = _detect_tier()

# Peak memory of each engine during a job, measured on an M5 Ultra (docs/STATUS.md). Used to suggest parallel_jobs.
ENGINE_PEAK_GB = {"video": 72, "image": 46, "face swap": 4}


def parallel_estimate() -> dict:
    """How many jobs this Mac can safely run at once: the largest k whose k heaviest engines fit together in the
    memory left after the macOS reserve (10 %, at least 16 GB). Jobs still share one GPU, so each runs slower."""
    usable = TIER["ram_gb"] - max(16, TIER["ram_gb"] * 0.10)
    peaks = sorted(ENGINE_PEAK_GB.values(), reverse=True)
    fits = [k for k in range(1, len(peaks) + 1) if sum(peaks[:k]) <= usable]
    return {"max": max(fits, default=1), "usable_gb": round(usable), "cpu_cores": os.cpu_count(), "peaks_gb": ENGINE_PEAK_GB}


def _stored() -> dict:
    """Only the values the user chose. Everything else follows DEFAULT_SETTINGS and the tier."""
    try:
        return {k: v for k, v in json.loads(SETTINGS_FILE.read_text()).items() if k in DEFAULT_SETTINGS}
    except (OSError, ValueError):
        return {}


def settings() -> dict:
    return DEFAULT_SETTINGS | TIER["recommended"] | _stored()


def overridden() -> list[str]:
    """Keys the user set by hand, which differ from what Atelier would pick."""
    auto = DEFAULT_SETTINGS | TIER["recommended"]
    return [k for k, v in _stored().items() if v != auto[k]]


def save_settings(values: dict) -> dict:
    """Validate and store the user's choices. A value of None returns a key to automatic.
    Raises ValueError with a message the UI can show."""
    clean, reset = {}, set()
    for key, value in values.items():
        if key not in DEFAULT_SETTINGS:
            continue
        if value is None:
            reset.add(key)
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
        elif key == "parallel_jobs":
            value = int(value)
            if not 1 <= value <= 3:
                raise ValueError("parallel jobs: 1 to 3 (one per engine)")
        elif key == "access_key":
            value = str(value).strip()
            if len(value) > 128 or not value.isprintable() or " " in value:
                raise ValueError("access key: up to 128 characters, no spaces")
        elif key.endswith("_dir") and value:
            path = Path(value).expanduser()
            if not path.is_absolute():
                raise ValueError(f"{key}: use a full path")
            path.mkdir(parents=True, exist_ok=True)  # raises if the drive is read-only or missing
            if not os.access(path, os.W_OK):
                raise ValueError(f"{key}: folder is not writable")
            value = str(path)
        clean[key] = value
    auto = DEFAULT_SETTINGS | TIER["recommended"]
    stored = {k: v for k, v in (_stored() | clean).items() if k not in reset and v != auto[k]}  # automatic values are not stored
    APP_DIR.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(stored, indent=2))
    return settings()


def _resolve() -> tuple[Path, Path]:
    if env := os.environ.get("ATELIER_HOME"):
        home = Path(env).expanduser()
        return home / "models", home
    s = settings()
    return (
        Path(s["models_dir"]) if s["models_dir"] else auto_folder("Atelier") / "models",  # shared by every copy
        Path(s["data_dir"]) if s["data_dir"] else auto_folder(APP_NAME),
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


def uv() -> str:
    """Path of uv. Apps started from Finder get a minimal PATH: look where uv usually lives, and next to a DMG install
    (its setup app copies the bundled uv to <Application Support>/<APP_NAME>/uv)."""
    import shutil
    for p in (shutil.which("uv"), str(APP_DIR / "uv"), "/opt/homebrew/bin/uv", str(Path.home() / ".local/bin/uv"),
              "/usr/local/bin/uv"):
        if p and Path(p).exists():
            return p
    raise RuntimeError("uv not found. Install it from https://docs.astral.sh/uv/ and try again.")
