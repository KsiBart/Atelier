"""App updates from GitHub releases.

Atelier runs either from a git checkout (scripts/build_app.sh), where an update fast-forwards the checkout to the
release tag, or from the folder the DMG's setup app installed (scripts/build_dmg.sh, marked by .installed-version),
where an update replaces the code with the release's source tarball. Both then run `uv sync` and restart. A git
checkout with local edits or commits that the release doesn't contain is never touched: it says so and leaves
updating to the developer.

A release is a GitHub release whose tag is `v<version>` (e.g. v0.2.0) and whose version is newer than
pyproject.toml's. Checks run on launch and every 6 hours while `check_updates` is on; nothing is downloaded until
the user presses Update.
"""

import importlib.metadata
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from . import config

ROOT = Path(__file__).resolve().parent.parent  # the folder the app runs from
CHECK_EVERY = 6 * 3600
INSTALLED = ROOT / ".installed-version"  # written by the DMG's setup app: this copy updates from tarballs
KEEP = {".venv", ".repo", ".installed-version"}  # survive a tarball update


def _repo_from_origin() -> str:
    """The GitHub owner/name this copy follows: .repo (DMG installs) or the checkout's origin, so a fork follows its
    own releases."""
    if (ROOT / ".repo").exists():
        return (ROOT / ".repo").read_text().strip()
    try:
        url = subprocess.run(["git", "remote", "get-url", "origin"], cwd=ROOT, capture_output=True, text=True, timeout=10).stdout.strip()
        if "github.com" in url:
            return url.split("github.com", 1)[1].lstrip(":/").removesuffix(".git")
    except (OSError, subprocess.SubprocessError):
        pass
    return config.BRAND["repo"]


REPO = _repo_from_origin()
_state = {"checked": 0.0, "latest": None, "error": None, "updating": False}
_lock = threading.Lock()


def current() -> str:
    try:
        return importlib.metadata.version(config.APP_PKG)
    except importlib.metadata.PackageNotFoundError:
        return "0.0.0"


def _parse(v: str) -> tuple[int, ...]:
    v = v.lstrip("v").split("-")[0].split("+")[0]
    return tuple(int(p) for p in v.split(".") if p.isdigit())


def newer(a: str, b: str) -> bool:
    """True when version a is newer than b."""
    return _parse(a) > _parse(b)


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, timeout=120)


def _fetch_latest() -> dict | None:
    req = urllib.request.Request(
        f"https://api.github.com/repos/{REPO}/releases/latest",
        headers={"Accept": "application/vnd.github+json", "User-Agent": f"{config.BRAND['short_name']}-updater"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            data = json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 404:  # no releases published yet
            return None
        raise
    return {"version": data["tag_name"].lstrip("v"), "tag": data["tag_name"], "notes": data.get("body") or "",
            "url": data["html_url"], "published": data.get("published_at")}


def check(force: bool = False) -> dict:
    """Ask GitHub for the latest release (cached for CHECK_EVERY unless forced)."""
    with _lock:
        fresh = time.time() - _state["checked"] < CHECK_EVERY
    if force or not fresh:
        try:
            latest = _fetch_latest()
            with _lock:
                _state.update(latest=latest, error=None, checked=time.time())
        except Exception as e:  # offline is normal for a local app: report it, never raise
            with _lock:
                _state.update(error=f"Could not reach GitHub ({type(e).__name__})", checked=time.time())
    return status()


def status() -> dict:
    with _lock:
        s = dict(_state)
    latest = s["latest"]
    return {
        "current": current(),
        "latest": latest,
        "available": bool(latest and newer(latest["version"], current())),
        "checked": s["checked"],
        "error": s["error"],
        "updating": s["updating"],
        "blocked": _blocked(),
    }


def _blocked() -> str | None:
    """Why this copy can't be updated in place, or None."""
    if not (ROOT / ".git").exists():
        if INSTALLED.exists():
            return None
        return f"This copy of {config.DISPLAY_NAME} is not a git checkout. Download the new version from GitHub."
    if _git("status", "--porcelain", "--untracked-files=no").stdout.strip():
        return "This checkout has local changes. Commit or stash them, then update with git."
    return None


def _uv() -> str:
    return config.uv()


def _replace_code(src: Path) -> None:
    """Swap this copy's code for the release in src, keeping KEEP (the venv, the repo name, the install marker)."""
    for item in ROOT.iterdir():
        if item.name not in KEEP:
            shutil.rmtree(item) if item.is_dir() and not item.is_symlink() else item.unlink()
    for item in src.iterdir():
        shutil.move(str(item), ROOT / item.name)


def _download_release(tag: str) -> None:
    """Download the release's source tarball from GitHub and put it in place of the current code."""
    url = f"https://github.com/{REPO}/archive/refs/tags/{tag}.tar.gz"
    req = urllib.request.Request(url, headers={"User-Agent": f"{config.BRAND['short_name']}-updater"})
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "release.tar.gz"
        with urllib.request.urlopen(req, timeout=60) as r, open(archive, "wb") as f:
            shutil.copyfileobj(r, f)
        with tarfile.open(archive) as t:
            t.extractall(Path(tmp) / "src", filter="data")
        (top,) = (Path(tmp) / "src").iterdir()  # GitHub wraps the tree in <repo>-<version>/
        _replace_code(top)


def _installed_launcher() -> bool:
    """Is there an app in /Applications whose launcher runs this checkout? (Found by content: works for any app name.)"""
    for exe in Path("/Applications").glob("*.app/Contents/MacOS/*"):
        try:
            if exe.stat().st_size < 4096 and f'cd "{ROOT}"' in exe.read_text(errors="ignore"):
                return True
        except OSError:
            continue
    return False


def _rebuild() -> None:
    """Rebuild the launcher app so a new icon or name arrives with the update. The code is already updated, so a
    failure here is logged, not raised: the app still runs."""
    script = ROOT / "scripts/build_app.sh"
    if not script.exists():
        return
    args = [str(script), "--install"] if _installed_launcher() else [str(script)]
    env = os.environ | {"PATH": f"{Path(_uv()).parent}:{os.environ.get('PATH', '/usr/bin:/bin')}"}
    r = subprocess.run(args, cwd=ROOT, capture_output=True, text=True, timeout=300, env=env)
    if r.returncode:
        (config.LOGS / "update.log").write_text(r.stdout + r.stderr)


def apply() -> None:
    """Fast-forward to the latest release, sync dependencies and rebuild the app. Raises with a readable message on
    any problem."""
    st = check(force=True)
    if not st["available"]:
        raise RuntimeError("Already up to date.")
    if st["blocked"]:
        raise RuntimeError(st["blocked"])
    tag = st["latest"]["tag"]
    with _lock:
        _state["updating"] = True
    try:
        if (ROOT / ".git").exists():
            for args in (("fetch", "--tags", "origin"), ("merge", "--ff-only", tag)):
                r = _git(*args)
                if r.returncode:
                    raise RuntimeError(f"git {' '.join(args)} failed: {(r.stderr or r.stdout).strip()[:300]}")
        else:
            _download_release(tag)
        r = subprocess.run([_uv(), "sync", "--frozen"], cwd=ROOT, capture_output=True, text=True, timeout=1800)
        if r.returncode:
            (config.LOGS / "update.log").write_text(r.stdout + r.stderr)
            raise RuntimeError(f"Updating Python packages failed. See {config.LOGS / 'update.log'}")
        if INSTALLED.exists():
            INSTALLED.write_text(st["latest"]["version"])
        else:
            _rebuild()  # the DMG's setup app needs no rebuild: it runs whatever code is installed
    finally:
        with _lock:
            _state["updating"] = False


def start_background_checks() -> None:
    def loop():
        while True:
            if config.settings()["check_updates"]:
                check()
            time.sleep(CHECK_EVERY)

    threading.Thread(target=loop, daemon=True, name="update-check").start()
