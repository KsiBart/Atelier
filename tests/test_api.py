"""API + queue tests with a fake engine and a temporary home folder. No models, runs in seconds."""

import os
import sys
import tempfile
import time
import types
from pathlib import Path

os.environ["ATELIER_HOME"] = tempfile.mkdtemp(prefix="atelier-test-")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from atelier import config, engines, models  # noqa: E402


class FakeEngine:
    def run(self, job, model, progress):
        for i in range(5):
            progress((i + 1) / 5, f"step {i + 1}")
            time.sleep(0.02 if not job.params.get("slow") else 0.2)
        out = engines.output_path(job, "png")
        out.write_bytes(b"png")
        return [out]

    def unload(self):
        pass


fake = types.ModuleType("fake_engine")
fake.Engine = FakeEngine
sys.modules["fake_engine"] = fake
engines.ENGINES["mlx_image"] = "fake_engine"
(config.MODELS / "qwen-image-2.1.installed").write_text("test")

from atelier.server import app  # noqa: E402

client = TestClient(app)


def wait(job_id, states=("done", "error", "cancelled"), timeout=5):
    end = time.time() + timeout
    while time.time() < end:
        job = next(j for j in client.get("/api/jobs").json() if j["id"] == job_id)
        if job["state"] in states:
            return job
        time.sleep(0.02)
    raise AssertionError(f"job stuck in {job['state']}")


def test_models_list_reports_install_state():
    states = {m["id"]: m["status"]["state"] for m in client.get("/api/models").json()}
    assert states["qwen-image-2.1"] == "installed"
    assert states["qwen-image-2.1-turbo"] == "available"


def test_image_job_runs_and_writes_output():
    job = client.post("/api/jobs", json={"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "a cat"}}).json()
    done = wait(job["id"])
    assert done["state"] == "done" and done["progress"] == 1
    assert (config.OUTPUTS / done["outputs"][0]).read_bytes() == b"png"
    assert client.get(f"/outputs/{done['outputs'][0]}").status_code == 200


def test_cancel_running_job():
    job = client.post("/api/jobs", json={"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "x", "slow": True}}).json()
    wait(job["id"], states=("running",))
    client.post(f"/api/jobs/{job['id']}/cancel")
    assert wait(job["id"])["state"] == "cancelled"


def test_delete_removes_files():
    job = wait(client.post("/api/jobs", json={"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "y"}}).json()["id"])
    client.delete(f"/api/jobs/{job['id']}")
    assert not (config.OUTPUTS / job["outputs"][0]).exists()
    assert job["id"] not in [j["id"] for j in client.get("/api/jobs").json()]


@pytest.mark.parametrize(
    "body, status",
    [
        ({"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "  "}}, 400),
        ({"kind": "image", "model": "nope", "params": {"prompt": "a"}}, 404),
        ({"kind": "image", "model": "qwen-image-2.1-turbo", "params": {"prompt": "a"}}, 409),
        ({"kind": "video", "model": "qwen-image-2.1", "params": {"prompt": "a"}}, 400),
        ({"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "a", "image": "../../etc/passwd"}}, 400),
        ({"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "a", "image": "missing.png"}}, 400),
    ],
)
def test_rejects_bad_jobs(body, status):
    assert client.post("/api/jobs", json=body).status_code == status


def test_upload_gets_random_name():
    r = client.put("/api/uploads/my face.JPG", content=b"jpeg")
    name = r.json()["name"]
    assert name.endswith(".jpg") and "face" not in name
    assert (config.UPLOADS / name).read_bytes() == b"jpeg"
    assert client.put("/api/uploads/noextension", content=b"x").status_code == 400


def test_plan_files_keeps_only_indexed_shards(monkeypatch, tmp_path):
    index = tmp_path / "index.json"
    index.write_text('{"weight_map": {"a": "m-1-of-2.safetensors", "b": "m-2-of-2.safetensors"}}')
    siblings = [types.SimpleNamespace(rfilename=f, size=1) for f in [
        "t/m.safetensors.index.json", "t/m-1-of-2.safetensors", "t/m-2-of-2.safetensors",
        "t/m-1-of-4.safetensors", "full/x.safetensors", "vae/v.safetensors"]]
    monkeypatch.setattr(models, "HfApi", lambda: types.SimpleNamespace(model_info=lambda *a, **k: types.SimpleNamespace(siblings=siblings)))
    monkeypatch.setattr(models, "hf_hub_download", lambda repo, f: str(index))
    files = [f for f, _ in models.plan_files("r", ("full/*",))]
    assert files == ["t/m-1-of-2.safetensors", "t/m-2-of-2.safetensors", "t/m.safetensors.index.json", "vae/v.safetensors"]


def test_settings_validate_and_flag_restart(tmp_path):
    body = client.get("/api/settings").json()
    assert body["values"]["theme"] == "system" and not body["restart_needed"]
    assert client.put("/api/settings", json={"theme": "purple"}).status_code == 400
    assert client.put("/api/settings", json={"port": 80}).status_code == 400
    assert client.put("/api/settings", json={"models_dir": "relative/path"}).status_code == 400
    r = client.put("/api/settings", json={"theme": "dark", "models_dir": str(tmp_path / "m"), "unknown": 1}).json()
    assert r["values"]["theme"] == "dark" and r["restart_needed"] and "unknown" not in r["values"]
    assert (tmp_path / "m").is_dir()
    client.put("/api/settings", json={"models_dir": ""})
    assert not client.get("/api/settings").json()["restart_needed"]


def test_unload_refused_while_running():
    job = client.post("/api/jobs", json={"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "x", "slow": True}}).json()
    wait(job["id"], states=("running",))
    assert client.post("/api/engines/unload").status_code == 409
    wait(job["id"])
    assert client.post("/api/engines/unload").status_code == 200


def test_tier_defaults_follow_hardware_and_only_overrides_are_stored(monkeypatch):
    from atelier import config as c

    monkeypatch.setitem(c.TIER, "recommended", {"image_precision": "8", "keep_models_loaded": False, "video_cpu_offload": True})
    client.put("/api/settings", json={"image_precision": None, "keep_models_loaded": None, "video_cpu_offload": None})
    body = client.get("/api/settings").json()
    assert body["values"]["image_precision"] == "8" and "image_precision" not in body["overridden"]
    body = client.put("/api/settings", json={"image_precision": "bf16"}).json()
    assert body["values"]["image_precision"] == "bf16" and "image_precision" in body["overridden"]
    assert "keep_models_loaded" not in __import__("json").loads(c.SETTINGS_FILE.read_text())  # automatic values are never frozen
    body = client.put("/api/settings", json={"image_precision": None}).json()
    assert body["values"]["image_precision"] == "8" and "image_precision" not in body["overridden"]
