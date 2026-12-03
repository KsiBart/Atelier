"""Live machine stats for the Monitor panel. No sudo: GPU numbers come from the IOAccelerator registry entry."""

import os
import re
import shutil
import subprocess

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


def snapshot() -> dict:
    vm = psutil.virtual_memory()
    disk = shutil.disk_usage(config.HOME)
    children = _proc.children(recursive=True)
    rss = _proc.memory_info().rss + sum(c.memory_info().rss for c in children if c.is_running())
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
