"""Dynamic GPU memory cap shared by the engines (PyTorch for video, MLX for images).

On Apple Silicon the GPU uses the same RAM as everything else. Nothing in PyTorch or MLX stops an overrun before
macOS runs out of memory: PyTorch's own limit is 1.7x the recommended GPU memory (408 GB on a 256 GB Mac). On
2026-12-03 an overrun took the whole Mac down. So before every model load and every job each engine sets a cap:

    budget = what this engine holds now + free RAM + reclaimable file cache - RESERVE

RESERVE (10% of RAM, at least 16 GB) always stays with macOS, the display and other apps. Everything else can be
used: no fixed percentage. The cap never exceeds the GPU's recommended working set (iogpu.wired_limit_mb). If a job
needs more than the budget, the engine raises its normal out-of-memory error and the Mac keeps running.
Lessons from the ComfyUI mps_fixes work (2026-11-09/12).
"""

import re
import subprocess

import psutil

RESERVE = max(16 * 2**30, int(psutil.virtual_memory().total * 0.10))
MINIMUM = 8 * 2**30  # below this nothing runs anyway; the job will fail cleanly with out-of-memory


def free_and_file_cache() -> tuple[int, int]:
    """Free pages and file-backed pages from vm_stat. macOS gives file cache up before it compresses anything, so
    both are memory a job can take without hurting other apps."""
    out = subprocess.run(["vm_stat"], capture_output=True, text=True, timeout=5).stdout
    page = int(re.search(r"page size of (\d+) bytes", out).group(1))
    return tuple(int(re.search(name + r":\s+(\d+)", out).group(1)) * page for name in ("Pages free", "File-backed pages"))


def budget(own: int, ceiling: int) -> int:
    """Bytes the engine may hold for the next job. `own` = what it holds now, `ceiling` = GPU recommended working set."""
    free, file_cache = free_and_file_cache()
    return max(MINIMUM, min(ceiling, own + free + file_cache - RESERVE))


def cap_torch() -> int | None:
    try:
        import torch

        ceiling = torch.mps.recommended_max_memory()
        limit = budget(torch.mps.driver_allocated_memory(), ceiling)
        torch.mps.set_per_process_memory_fraction(limit / ceiling)
        return limit
    except Exception:  # a guard must never stop a job
        return None


def cap_mlx() -> int | None:
    try:
        import mlx.core as mx

        ceiling = mx.device_info()["max_recommended_working_set_size"]
        limit = budget(mx.get_active_memory() + mx.get_cache_memory(), ceiling)
        mx.set_memory_limit(limit)
        return limit
    except Exception:
        return None
