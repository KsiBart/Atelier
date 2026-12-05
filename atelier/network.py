"""Sharing Atelier on the local network (Settings → Network, off by default).

Off: the server listens on 127.0.0.1 only. On: it listens on every interface, and other devices (the iOS app) reach
a fixed set of routes, with the access key if one is set (server.LanGuard). Each running Atelier announces itself
with Bonjour (`_atelier._tcp`), so a phone lists every Atelier on the Wi-Fi by name and port.
"""

import os
import signal
import socket
import subprocess

from . import config

SERVICE = "_atelier._tcp"
_PID_FILE = config.APP_DIR / "bonjour.pid"
_announcer: subprocess.Popen | None = None


def host() -> str:
    return "0.0.0.0" if config.settings()["share_on_network"] else "127.0.0.1"


def free_port(preferred: int = 7860) -> int:
    """The first free port from `preferred`: stable across launches, and a second copy of Atelier gets the next one."""
    for port in range(preferred, min(preferred + 100, 65536)):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) == 0:  # another Atelier (or anything) is listening
                continue
        with socket.socket() as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # as uvicorn binds: a port just freed by a restart is free
            try:
                s.bind((host(), port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"no free port from {preferred}")


def local_url(port: int) -> str:
    name = subprocess.run(["scutil", "--get", "LocalHostName"], capture_output=True, text=True).stdout.strip()
    return f"http://{name or socket.gethostname()}.local:{port}"


def announce(port: int) -> None:
    """Advertise this Atelier on the Wi-Fi while it runs (dns-sd ships with macOS). No-op when sharing is off."""
    global _announcer
    stop()
    if not config.settings()["share_on_network"]:
        return
    # url: the phone can connect at once, without resolving the service first (that can stall behind permission prompts)
    txt = [f"name={config.DISPLAY_NAME}", f"key={'yes' if config.settings()['access_key'] else 'no'}", f"url={local_url(port)}"]
    args = ["-R", f"{config.DISPLAY_NAME} on {socket.gethostname().split('.')[0]}", SERVICE, "local", str(port), *txt]
    # a small shell runs dns-sd and ends it when this app is gone, even after a crash or kill -9: phones would
    # otherwise keep listing a Mac that no longer answers
    watch = f'dns-sd "$@" & d=$!; trap "kill $d" TERM; while kill -0 {os.getpid()} && kill -0 $d; do sleep 2; done 2>/dev/null; kill $d 2>/dev/null'
    _announcer = subprocess.Popen(["/bin/sh", "-c", watch, "dns-sd-watch", *args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    _PID_FILE.write_text(str(_announcer.pid))


def stop() -> None:
    """End the announcement, including one left over by a run that crashed."""
    global _announcer
    if _announcer:
        _announcer.terminate()
        _announcer = None
    try:
        pid = int(_PID_FILE.read_text())
        if b"dns-sd" in subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True).stdout:
            os.kill(pid, signal.SIGTERM)
    except (OSError, ValueError):
        pass
    _PID_FILE.unlink(missing_ok=True)
