"""The server shares the GIL with the engine threads: an engine call that holds the GIL for seconds freezes every
request and the window's websocket. These check the calls we know about, on the real GPU (skipped without one)."""

import threading
import time

import pytest

torch = pytest.importorskip("torch")
pytestmark = pytest.mark.skipif(not torch.backends.mps.is_available(), reason="needs the Apple GPU")


def worst_stall(fn) -> float:
    """Run fn on another thread (like an engine); return the longest this thread waited for the GIL meanwhile."""
    t = threading.Thread(target=fn)
    worst = 0.0
    t.start()
    while t.is_alive():
        start = time.perf_counter()
        time.sleep(0.005)
        worst = max(worst, time.perf_counter() - start - 0.005)
    t.join()
    return worst


def queue_gpu_work(seconds: float = 1.0):
    """Queue about `seconds` of GPU work without waiting for it, like a pipeline between two synchronize calls."""
    a = torch.randn(4096, 4096, device="mps")
    torch.mps.synchronize()
    start, x = time.perf_counter(), a
    for _ in range(20):
        x = (x @ a) / 4096
    torch.mps.synchronize()
    per_batch = time.perf_counter() - start
    for _ in range(int(seconds / per_batch) + 1):
        for _ in range(20):
            x = (x @ a) / 4096
    return x


def test_empty_torch_cache_does_not_hold_the_gil_while_the_gpu_works():
    from atelier.engines.memory import empty_torch_cache

    # Queued and emptied on one thread, like an engine: empty_cache only waits for its own thread's GPU work.
    assert worst_stall(lambda: (queue_gpu_work(), empty_torch_cache())) < 0.3


def test_free_torch_modules_frees_a_chunk_at_a_time(monkeypatch):
    from atelier.engines import memory

    calls = []
    monkeypatch.setattr(memory, "empty_torch_cache", lambda: calls.append(1))
    net = torch.nn.Sequential(*[torch.nn.Linear(256, 256) for _ in range(8)])  # 8 x 263 KB of weights
    memory.free_torch_modules([net, net[0]], chunk=500_000)  # a module seen twice (shared by two pipelines) is skipped
    assert all(t.device.type == "meta" for t in net.parameters())
    assert len(calls) == 4 + 1  # every ~2 layers, then once at the end
