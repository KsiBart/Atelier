"""Tarball updates (DMG installs): the code is replaced, the venv and the install marker stay."""

from atelier import updates


def test_replace_code_keeps_venv_and_marker(tmp_path, monkeypatch):
    root, src = tmp_path / "app", tmp_path / "src"
    (root / ".venv/bin").mkdir(parents=True)
    (root / ".venv/bin/python").write_text("venv")
    (root / ".installed-version").write_text("0.4.1")
    (root / ".repo").write_text("KsiBart/DeNoir-Studio")
    (root / "atelier").mkdir()
    (root / "atelier/old.py").write_text("old")
    (root / "pyproject.toml").write_text("old")
    (src / "atelier").mkdir(parents=True)
    (src / "atelier/new.py").write_text("new")
    (src / "pyproject.toml").write_text("new")
    monkeypatch.setattr(updates, "ROOT", root)

    updates._replace_code(src)

    assert (root / ".venv/bin/python").read_text() == "venv"
    assert (root / ".installed-version").read_text() == "0.4.1"
    assert (root / ".repo").read_text() == "KsiBart/DeNoir-Studio"
    assert (root / "atelier/new.py").exists() and not (root / "atelier/old.py").exists()
    assert (root / "pyproject.toml").read_text() == "new"


def test_dmg_install_is_not_blocked(tmp_path, monkeypatch):
    (tmp_path / ".installed-version").write_text("0.4.1")
    monkeypatch.setattr(updates, "ROOT", tmp_path)
    monkeypatch.setattr(updates, "INSTALLED", tmp_path / ".installed-version")
    assert updates._blocked() is None
