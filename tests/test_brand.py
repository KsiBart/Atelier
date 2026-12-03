"""The brand (name, logo) lives only in atelier/ui/brand/: changing it there must change the app everywhere and move
no data."""

from pathlib import Path

from atelier import config

ROOT = Path(config.__file__).parent


def test_brand_file_drives_the_shown_name():
    assert config.DISPLAY_NAME == config.BRAND["name"]
    assert (ROOT / "ui/brand/logo.svg").exists() and (ROOT / "ui/brand/logo.png").exists()


def test_data_folder_follows_the_codename_not_the_brand():
    assert config.APP_NAME == config.BRAND["codename"]
    assert config.DISPLAY_NAME not in str(config.APP_DIR) or config.DISPLAY_NAME == config.APP_NAME


def test_no_file_hard_codes_the_brand_name():
    name = config.DISPLAY_NAME
    hits = [str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
            if p.suffix in {".py", ".js", ".html", ".css"} and name in p.read_text(errors="ignore")]
    assert hits == [], f"{name!r} is hard-coded in {hits}; read it from brand.json instead"
