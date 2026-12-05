"""Crash logging: a run that dies leaves a marker; the next start reports what was running and records it as failed."""

import os
import sys
import tempfile
import threading
import types

os.environ.setdefault("ATELIER_HOME", tempfile.mkdtemp(prefix="atelier-test-"))

from atelier import config, crashlog  # noqa: E402
from atelier.jobs import Job, Queue  # noqa: E402
from atelier.models import BY_ID  # noqa: E402


def _new_process():
    """What a fresh start sees: module state gone, files on disk kept."""
    crashlog._marker.clear()
    crashlog._last = None
    crashlog.log.handlers.clear()
    crashlog._shared = False
    crashlog._stopped.clear()


def test_clean_exit_leaves_no_notice():
    hooks = sys.excepthook, threading.excepthook
    try:
        _new_process()
        crashlog.start("9.9.9")
        crashlog.stop()
        _new_process()
        (config.LOGS / "last-crash.json").unlink(missing_ok=True)
        crashlog.start("9.9.9")
        assert crashlog.last_crash() is None
        crashlog.stop()
    finally:
        sys.excepthook, threading.excepthook = hooks


def test_crash_during_a_job_is_reported_and_recorded():
    hooks = sys.excepthook, threading.excepthook
    try:
        _new_process()
        crashlog.start("9.9.9")
        job = Job(kind="video", model="ltx-2.5", params={"prompt": "secret", "fast": True, "width": 768, "height": 512}, started=1.0)
        crashlog.job_started(job, BY_ID["ltx-2.5"])
        # the process dies here: no stop(), running.json stays (with a pid that no longer runs)
        import json
        marker = json.loads((config.LOGS / "running.json").read_text())
        (config.LOGS / "running.json").write_text(json.dumps(marker | {"pid": 999999}))
        _new_process()
        crashlog.start("9.9.9")
        c = crashlog.last_crash()
        assert c["jobs"][0]["kind"] == "video" and c["jobs"][0]["fast"] and c["jobs"][0]["size"] == "768x512"
        assert c["jobs"][0]["id"] == job.id  # the UI matches it to the job's error card
        assert "secret" not in (config.LOGS / "last-crash.json").read_text()  # no prompts in logs

        q = Queue.__new__(Queue)  # only the history part, no worker threads
        q.jobs, q._listeners, q._cv = {}, [], threading.Condition()
        day = config.OUTPUTS / "2026-12-05"
        day.mkdir(parents=True, exist_ok=True)
        for name in (f"{job.id}-1.png", f"{job.id}.png", f"{job.id}-1.raw.png", f"{job.id}.poster.jpg"):  # saved before the crash
            (day / name).write_bytes(b"png")
        q._record_lost_jobs()
        assert q.jobs[job.id].state == "cancelled" and "stopped unexpectedly" in q.jobs[job.id].error
        assert q.jobs[job.id].outputs == [f"2026-12-05/{job.id}.png", f"2026-12-05/{job.id}-1.png"]  # in the run's order, in the gallery
        assert crashlog.lost_jobs() == {}  # recorded once, not again at the next start

        crashlog.dismiss()
        assert crashlog.last_crash() is None
        crashlog.stop()
        _new_process()
        crashlog.start("9.9.9")
        assert crashlog.last_crash() is None  # dismissed stays dismissed
        crashlog.stop()
    finally:
        sys.excepthook, threading.excepthook = hooks


def test_second_copy_on_the_same_folder_is_not_a_crash():
    import json

    import psutil

    hooks = sys.excepthook, threading.excepthook
    try:
        _new_process()
        crashlog._shared = False
        (config.LOGS / "last-crash.json").unlink(missing_ok=True)
        live = {"pid": os.getpid(), "started": psutil.Process().create_time() + 1, "jobs": {"x": {"kind": "video"}}}
        (config.LOGS / "running.json").write_text(json.dumps(live))
        crashlog.start("9.9.9")
        assert crashlog.last_crash() is None and crashlog.lost_jobs() == {}
        crashlog.stop()
        assert json.loads((config.LOGS / "running.json").read_text()) == live  # the other copy's marker is kept
    finally:
        crashlog._shared = False
        (config.LOGS / "running.json").unlink(missing_ok=True)
        sys.excepthook, threading.excepthook = hooks


def test_a_restart_waits_for_the_old_copy_to_exit_instead_of_sharing():
    import json
    import subprocess

    hooks = sys.excepthook, threading.excepthook
    old = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(1.5)"])
    try:
        _new_process()
        import psutil
        (config.LOGS / "running.json").write_text(json.dumps({"pid": old.pid, "started": psutil.Process(old.pid).create_time() + 1, "jobs": {}}))
        crashlog.start("9.9.9")
        assert not crashlog.shared()  # the old copy exited within the wait: this copy owns the folder and its jobs
        crashlog.stop()
    finally:
        old.wait()
        crashlog._shared = False
        sys.excepthook, threading.excepthook = hooks


def test_the_marker_survives_parallel_saves():
    import json

    hooks = sys.excepthook, threading.excepthook
    try:
        _new_process()
        crashlog.start("9.9.9")
        errors = []

        def save():
            try:
                for _ in range(200):
                    crashlog._save_marker()
            except Exception as e:  # a race lost the temp file: FileNotFoundError killed a job worker before
                errors.append(e)

        threads = [threading.Thread(target=save) for _ in range(4)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        assert not errors and json.loads((config.LOGS / "running.json").read_text())["pid"] == os.getpid()
        crashlog.stop()
    finally:
        sys.excepthook, threading.excepthook = hooks
