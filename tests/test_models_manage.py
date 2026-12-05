"""Models screen API: disk summary, pause / resume / cancel a download, remove a model, free-space check, Later."""

import threading
import time

from test_api import client, wait  # one app and temporary home for every API test

from atelier import config, models


def _blobs(model):
    folder = models.repo_dir(model) / "blobs"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def test_disk_summary_names_the_drive_and_counts_installed_models():
    d = client.get("/api/models/disk").json()
    assert d["free"] > 0 and d["total"] >= d["free"] and d["volume"]
    assert d["installed_gb"] == round(sum(m.size_gb for m in models.CATALOG if models.is_installed(m)), 2)


def test_pause_keeps_files_resume_goes_on_and_cancel_removes_them(monkeypatch):
    model = models.BY_ID["qwen-image-2.1-turbo"]
    blobs = _blobs(model)
    monkeypatch.setattr(models, "plan_files", lambda repo, ignore: ([("a.safetensors", 300), ("b.safetensors", 100)], "abc"))
    started = threading.Event()

    def download(repo, name, revision=None, tqdm_class=None):
        (blobs / name).write_bytes(b"0" * 10)
        started.set()
        bar = tqdm_class(total=100)
        while True:  # a big file: only the stop event ends it
            bar.update(1)
            time.sleep(0.01)

    monkeypatch.setattr(models, "hf_hub_download", download)
    assert client.post(f"/api/models/{model.id}/install").json()["status"]["state"] == "downloading"
    assert started.wait(3)
    paused = client.post(f"/api/models/{model.id}/pause").json()["status"]
    assert paused["state"] == "paused" and paused["total"] == 400
    assert (blobs / "a.safetensors").exists()  # Resume goes on from here

    models._progress.pop(model.id)  # as after a restart: the files on disk still say "paused"
    assert models.status(model)["status"] == {"state": "paused", "done": 10, "total": int(model.size_gb * 1e9)}

    started.clear()
    client.post(f"/api/models/{model.id}/install")
    assert started.wait(3)
    cancelled = client.post(f"/api/models/{model.id}/cancel").json()["status"]
    assert cancelled["state"] == "available" and not models.repo_dir(model).exists()


def test_install_refuses_when_the_drive_is_too_small(monkeypatch):
    monkeypatch.setattr(models, "disk", lambda: {"free": 3 * 10**9, "total": 10**12, "volume": "Macintosh HD", "installed_gb": 0})
    r = client.post("/api/models/qwen-image-2.1-turbo/install")
    assert r.status_code == 507 and r.json()["detail"].startswith("The drive is full: 3 GB free, 32.5 GB needed")


def test_remove_deletes_the_weights_but_not_while_a_job_uses_them():
    model = models.BY_ID["birefnet"]
    (_blobs(model) / "w.safetensors").write_bytes(b"0" * 1000)
    job = client.post("/api/jobs", json={"kind": "image", "model": "qwen-image-2.1", "params": {"prompt": "x", "slow": True}}).json()
    busy = client.delete("/api/models/qwen-image-2.1")
    assert busy.status_code == 409 and "in use" in busy.json()["detail"]
    client.post(f"/api/jobs/{job['id']}/cancel")
    wait(job["id"])

    r = client.delete(f"/api/models/{model.id}").json()
    assert r["freed"] == 1000 and r["model"]["status"]["state"] == "available"
    assert not models.repo_dir(model).exists() and not models._marker(model).exists()
    (config.MODELS / "birefnet.installed").write_text("test")  # the other tests expect it installed


def test_later_hides_an_update_until_the_next_check():
    models._updates.setdefault("models", {})["birefnet"] = {"revision": "abcd1234", "url": "u"}
    assert client.get("/api/models").json()[4]["update"]
    assert client.post("/api/models/birefnet/later").json()["update"] is None
    assert "birefnet" not in models.updates().get("models", {})


def test_reveal_opens_the_models_folder(monkeypatch):
    opened = []
    monkeypatch.setattr("atelier.server.subprocess.run", lambda cmd, **k: opened.append(cmd))
    assert client.post("/api/models/facefusion/reveal").json() == {"ok": True}
    assert opened and opened[0][0] == "open"


def test_downloading_says_whether_any_model_is_downloading():
    model = models.BY_ID["qwen-image-2.1-turbo"]
    assert not models.downloading()
    models._progress[model.id] = {"state": "paused", "done": 1, "total": 2}
    assert not models.downloading()
    models._progress[model.id] = {"state": "downloading", "done": 1, "total": 2}
    try:
        assert models.downloading()  # every window's snapshot carries it: a download started elsewhere shows at once
    finally:
        models._progress.pop(model.id)
