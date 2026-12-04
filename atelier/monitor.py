"""Live machine stats for the Monitor panel. No sudo: GPU numbers come from the IOAccelerator registry entry."""

import os
import re
import shutil
import subprocess
import time

import psutil

from . import config, engines

_proc = psutil.Process(os.getpid())
_GPU_KEYS = {"Device Utilization %": "gpu_util", "In use system memory": "gpu_mem_used"}


def _gpu() -> dict:
    try:
        out = subprocess.run(
            ["ioreg", "-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"], capture_output=True, text=True, timeout=2
        ).stdout
    except (OSError, subprocess.TimeoutExpired):
        return {}
    stats = {}
    for key, name in _GPU_KEYS.items():
        if m := re.search(rf'"{re.escape(key)}"=(\d+)', out):
            stats[name] = int(m.group(1))
    return stats


def _gpu_limit() -> int:
    """Bytes the GPU may wire. macOS defaults to ~75% of RAM unless iogpu.wired_limit_mb is raised."""
    try:
        mb = int(subprocess.run(["sysctl", "-n", "iogpu.wired_limit_mb"], capture_output=True, text=True).stdout)
    except ValueError:
        mb = 0
    return mb * 2**20 if mb else int(psutil.virtual_memory().total * 0.75)


GPU_LIMIT = _gpu_limit()


def _rss(proc) -> int:
    try:
        return proc.memory_info().rss
    except psutil.Error:  # a child (FaceFusion, the Wi-Fi announcer) can exit between listing and reading
        return 0


_disk = (0.0, None)  # (when, usage): the data drive is asked at most every 30 s (it can be slow while a model loads)


def _disk_usage():
    global _disk
    if time.time() - _disk[0] > 30:
        _disk = (time.time(), shutil.disk_usage(config.HOME))
    return _disk[1]


def snapshot() -> dict:
    vm = psutil.virtual_memory()
    disk = _disk_usage()
    rss = _rss(_proc) + sum(_rss(c) for c in _proc.children(recursive=True))
    loaded = engines.loaded()
    gpu = _gpu()
    # macOS's IOAccelerator counter misses MLX buffers; never report less than our own engines hold.
    gpu["gpu_mem_used"] = max(gpu.get("gpu_mem_used", 0), sum(e["memory"] or 0 for e in loaded))
    return {
        "cpu_percent": psutil.cpu_percent(),
        "ram_total": vm.total,
        "ram_used": vm.total - vm.available,
        "app_rss": rss,
        "gpu_limit": GPU_LIMIT,
        "disk_free": disk.free,
        "disk_total": disk.total,
        "home": str(config.HOME),
        "models_dir": str(config.MODELS),
        "engines": loaded,
        **gpu,
    }
