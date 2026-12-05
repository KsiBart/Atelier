"""Monitor: the honest memory split and Unload for one engine, with the fake engine from test_api."""

from test_api import client, wait  # noqa: F401  (sets up the temporary home and the fake engines)

from atelier import engines, monitor

GB = 2**30


def test_memory_split_counts_our_engines_as_ours_not_other_apps():
    # 256 GB Mac, 135 GB used, 87 GB wired of which 23 GB are our image engine's GPU buffers, app RSS 2 GB
    m = monitor.memory_split(256 * GB, 135 * GB, 87 * GB, 2 * GB, 23 * GB)
    assert m == {"app": 23 * GB, "system": 64 * GB, "other": 48 * GB, "free": 121 * GB}
    # a separate process (FaceFusion) reports no GPU memory: its RSS still counts as ours
    assert monitor.memory_split(64 * GB, 30 * GB, 10 * GB, 6 * GB, 0)["app"] == 6 * GB
    # the parts never add up to more than what is used
    m = monitor.memory_split(64 * GB, 10 * GB, 40 * GB, 8 * GB, 0)
    assert m["app"] + m["system"] + m["other"] == 10 * GB and min(m.values()) >= 0


def test_snapshot_has_the_split_and_the_models_drive():
    s = monitor.snapshot()
    assert set(s["memory"]) == {"app", "system", "other", "free"}
    assert s["models_free"] > 0


def test_unload_one_engine_refused_while_it_runs_a_job():
    assert client.post("/api/engines/mlx_image/unload").status_code in (200, 404)  # loaded by an earlier test, or not
    assert client.post("/api/engines/mlx_image/unload").status_code == 404
    job = client.post("/api/jobs", json={"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "x", "slow": True}}).json()
    wait(job["id"], states=("running",))
    assert client.post("/api/engines/mlx_image/unload").status_code == 409
    wait(job["id"])
    assert "mlx_image" in [e["name"] for e in engines.loaded()]
    assert client.post("/api/engines/mlx_image/unload").status_code == 200
    assert "mlx_image" not in [e["name"] for e in engines.loaded()]


def test_an_mlx_engines_memory_counts_mlxs_cache_too(monkeypatch):
    import sys
    import types

    wait(client.post("/api/jobs", json={"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "x"}}).json()["id"])
    monkeypatch.setitem(sys.modules, "mlx.core", types.SimpleNamespace(get_active_memory=lambda: 30 * GB, get_cache_memory=lambda: 60 * GB))
    assert next(e for e in engines.loaded() if e["name"] == "mlx_image")["memory"] == 90 * GB


def test_two_mlx_engines_share_one_counter_and_count_once(monkeypatch):
    two = [{"name": "mlx_image", "memory": 48 * GB}, {"name": "mlx_upscale", "memory": 48 * GB}, {"name": "ltx_video", "memory": 5 * GB}]
    monkeypatch.setattr(engines, "loaded", lambda: two)
    monkeypatch.setattr(monitor, "_gpu", lambda: {"gpu_mem_used": 0})
    s = monitor.snapshot()
    assert s["gpu_mem_used"] == 53 * GB and (s["memory"]["app"] == 53 * GB or s["memory"]["app"] == s["ram_used"])
