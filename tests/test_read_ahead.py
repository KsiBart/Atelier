"""engines.read_ahead: reads every file, reports GB progress, and stops when the job is cancelled."""

import pytest

from atelier.engines import read_ahead


class Stop(Exception):
    pass


def test_reads_all_and_reports_progress(tmp_path):
    files = []
    for i in range(3):
        f = tmp_path / f"w{i}.safetensors"
        f.write_bytes(b"x" * (3 << 20))
        files.append(f)
    seen = []
    read_ahead(files, lambda frac, stage="": seen.append(stage))
    assert seen[-1] == "Loading model · 0 of 0 GB"  # one update at the end (and one per GB on real models)


def test_cancel_stops_the_read(tmp_path):
    f = tmp_path / "big.safetensors"
    f.write_bytes(b"x" * (65 << 20))  # two 64 MB chunks: the first update would come at the end

    def progress(frac, stage=""):
        raise Stop()

    with pytest.raises(Stop):
        read_ahead([f], progress)
