"""The brand (name, logo) lives only in atelier/ui/brand/: changing it there must change the app everywhere and move
no data."""

from pathlib import Path

from atelier import config

ROOT = Path(config.__file__).parent


def test_brand_file_drives_the_shown_name():
    assert config.DISPLAY_NAME == config.BRAND["name"]
    assert (ROOT / "ui/brand/logo.svg").exists() and (ROOT / "ui/brand/logo.png").exists()


def test_folders_follow_the_brand_and_old_ones_move_once(tmp_path):
    import json
    support, volume = tmp_path / "Library/Application Support", tmp_path / "AI"
    old = config.BRAND["previous_names"][0]
    for parent in (support, volume):
        (parent / old / "outputs").mkdir(parents=True)
        (parent / old / "outputs/a.png").write_text("x")
    (support / old / "settings.json").write_text(json.dumps({"models_dir": str(volume / old / "models"), "theme": "dark"}))

    (volume / config.DISPLAY_NAME / "models" / "hf").mkdir(parents=True)  # empty folders made by an early import
    moved = config.move_previous_folders(home=tmp_path, volume=volume)
    assert len(moved) == 2
    for parent in (support, volume):
        assert (parent / config.DISPLAY_NAME / "outputs/a.png").read_text() == "x"
        assert (parent / old).is_symlink() and (parent / old / "outputs/a.png").exists()  # old paths keep working
    s = json.loads((support / config.DISPLAY_NAME / "settings.json").read_text())
    assert s == {"models_dir": str(volume / config.DISPLAY_NAME / "models"), "theme": "dark"}
    assert config.move_previous_folders(home=tmp_path, volume=volume) == []  # once only


def test_no_file_hard_codes_the_brand_name():
    name = config.DISPLAY_NAME
    hits = [str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
            if p.suffix in {".py", ".js", ".html", ".css"} and name in p.read_text(errors="ignore")]
    assert hits == [], f"{name!r} is hard-coded in {hits}; read it from brand.json instead"


def test_app_store_switches_gate_face_swap(monkeypatch):
    from fastapi.testclient import TestClient

    from atelier import server

    assert set(config.FEATURES) >= {"face_swap", "face_lock", "unfiltered"}
    monkeypatch.setitem(config.FEATURES, "face_swap", False)
    client = TestClient(server.app)
    assert client.get("/api/info").json()["features"]["face_swap"] is False
    r = client.post("/api/jobs", json={"kind": "faceswap", "model": "facefusion", "params": {"source": "a.png", "target": "b.png"}})
    assert r.status_code == 403


def test_app_store_switch_gates_avatars_from_photos(monkeypatch):
    from fastapi.testclient import TestClient

    from atelier import server

    assert config.FEATURES["avatar_photos"] is True  # the iPhone reads it from /api/info (macAllows)
    monkeypatch.setitem(config.FEATURES, "avatar_photos", False)
    client = TestClient(server.app)
    assert client.post("/api/avatars/detect", json={"photos": ["a.png"]}).status_code == 403
    assert client.post("/api/avatars", json={"name": "P", "photos": ["a.png"]}).status_code == 403
    assert client.post("/api/avatars", json={"name": "P", "detection": "x", "person": "p0"}).status_code == 403
