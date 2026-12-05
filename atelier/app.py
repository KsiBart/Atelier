"""Entry point: starts the local server on a free loopback port and opens the native window (WebKit via pywebview).

`atelier` opens the app. `atelier --server` runs only the server on port 7860 (for UI work in a browser).
"""

import atexit
import json
import os
import sys
import threading
import time
import urllib.request
from pathlib import Path

import uvicorn

from . import config, crashlog, network, updates  # config sets HF_HUB_CACHE before any engine imports


def _serve(port: int) -> uvicorn.Server:
    server = uvicorn.Server(uvicorn.Config("atelier.server:app", host=network.host(), port=port, log_level="warning"))
    threading.Thread(target=server.run, daemon=True, name="server").start()
    for _ in range(200):  # up to 10 s
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/settings", timeout=0.2)
            return server
        except OSError:
            time.sleep(0.05)
    raise RuntimeError("server did not start")


def _brand_process():
    """Show the app's own name (config.DISPLAY_NAME) and icon in the Dock and menu bar instead of 'Python'."""
    try:
        from AppKit import NSApplication, NSImage
        from Foundation import NSBundle

        NSBundle.mainBundle().infoDictionary()["CFBundleName"] = config.DISPLAY_NAME
        icon = Path(__file__).parent / "ui/brand/logo.png"
        if icon.exists():
            NSApplication.sharedApplication().setApplicationIconImage_(NSImage.alloc().initByReferencingFile_(str(icon)))
    except ImportError:
        pass


def _announce(port: int):
    """Tell agents where the API is (the window's port changes every launch): atelier-mcp reads this file."""
    (config.APP_DIR / "server.json").write_text(json.dumps({"url": f"http://127.0.0.1:{port}", "pid": os.getpid()}))
    from . import server

    server.listen_port = port
    network.announce(port)
    atexit.register(network.stop)


def main():
    crashlog.start(updates.current())
    chosen = config.settings()["port"]
    port = network.free_port(chosen or 7860)  # a chosen port too: another app on 127.0.0.1 would get this Mac's own requests
    if chosen and port != chosen:
        crashlog.log.warning("port %s is taken by another app: using %s (Settings → Network shows the port in use)", chosen, port)
    if "--server" in sys.argv:
        _announce(port)
        uvicorn.run("atelier.server:app", host=network.host(), port=port)
        return
    import webview

    from . import server

    _brand_process()
    _serve(port)
    _announce(port)

    def pick_folder():
        picked = window.create_file_dialog(webview.FileDialog.FOLDER)
        return picked[0] if picked else None

    server.pick_folder = pick_folder

    def save_dialog(filename):
        downloads = str(Path.home() / "Downloads")
        if filename:
            picked = window.create_file_dialog(webview.FileDialog.SAVE, directory=downloads, save_filename=filename)
        else:
            picked = window.create_file_dialog(webview.FileDialog.FOLDER, directory=downloads)
        return (picked if isinstance(picked, str) else picked[0]) if picked else None

    server.save_dialog = save_dialog
    window = webview.create_window(
        config.DISPLAY_NAME,
        f"http://127.0.0.1:{port}/",
        width=1440,
        height=920,
        min_size=(1024, 680),
        background_color="#0c0c0f",
    )
    # ⌘Q ends the process from Cocoa without running Python's atexit: mark a clean end when the window closes
    def closing(*_):
        server.queue.stop_unfinished(f"Stopped: {config.DISPLAY_NAME} quit")
        network.stop()  # the Bonjour announcement too: phones would keep listing this Mac
        crashlog.stop()

    window.events.closing += closing
    webview.start()


if __name__ == "__main__":
    main()
