"""Prompt helper against a fake OpenAI-compatible server (a local http.server): ok, unreachable, no model, timeout,
blocked, off. No real language model needed."""

import json
import os
import socket
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("ATELIER_HOME", tempfile.mkdtemp(prefix="atelier-test-"))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from atelier import config, prompt_helper  # noqa: E402
from atelier.server import app  # noqa: E402

client = TestClient(app)


class Fake:
    models = ["qwen3.8-flash"]
    answer = "A ginger cat asleep on a wooden windowsill, rain on the glass, soft grey daylight."
    delay = 0.0
    chat_error = None  # (status, body) to answer the chat with
    broken = None  # "partial": stop partway through the answer; "silent": close without answering; "drip": a byte at a time
    seen = []
    models_body = None  # what GET /models answers instead of the list


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/v1/models":
            if Fake.models_body is not None:
                return self._send(200, Fake.models_body[0])
            return self._send(200, {"object": "list", "data": [{"id": m, "object": "model"} for m in Fake.models]})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        Fake.seen.append(body)
        time.sleep(Fake.delay)
        if Fake.broken == "silent":
            return
        if Fake.broken in ("partial", "drip"):
            self.send_response(200)
            self.send_header("Content-Length", "500")
            self.end_headers()
            if Fake.broken == "partial":
                return self.wfile.write(b'{"choices": [{"message": {"content": "A red')
            try:
                for _ in range(40):
                    self.wfile.write(b" ")
                    self.wfile.flush()
                    time.sleep(0.25)
            except OSError:  # the app gave up on it, as it should
                pass
            return
        if Fake.chat_error:
            return self._send(*Fake.chat_error)
        self._send(200, {"model": body.get("model", "loaded-on-demand"), "choices": [{"message": {"role": "assistant", "content": Fake.answer}}]})


@pytest.fixture(scope="module")
def server():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}/v1"
    httpd.shutdown()


@pytest.fixture
def helper(server):
    Fake.models, Fake.delay, Fake.chat_error, Fake.seen, Fake.broken, Fake.models_body = ["qwen3.8-flash"], 0.0, None, [], None, None
    Fake.answer = "A ginger cat asleep on a wooden windowsill, rain on the glass, soft grey daylight."
    config.save_settings({"prompt_helper": True, "prompt_helper_url": server + "/", "prompt_helper_timeout": 5})
    yield server
    config.save_settings({"prompt_helper": None, "prompt_helper_url": None, "prompt_helper_timeout": None, "prompt_helper_model": None})


def enhance(prompt="a cat sleeping on a windowsill", kind="video"):
    return client.post("/api/prompts/enhance", json={"kind": kind, "prompt": prompt})


def test_defaults_are_off_and_local():
    s = config.settings()
    assert s["prompt_helper"] is False and s["prompt_helper_url"] == "http://127.0.0.1:47831/v1"
    r = enhance()
    assert r.status_code == 409 and r.json()["state"] == "off"


def test_ok_returns_the_rewrite_beside_the_prompt(helper):
    r = enhance()
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["enhanced"] == Fake.answer and j["model"] == "qwen3.8-flash" and j["local"] and isinstance(j["ms"], int)
    sent = Fake.seen[-1]
    assert sent["model"] == "qwen3.8-flash" and "LTX-2.5" in sent["messages"][0]["content"]
    assert sent["messages"][1]["content"] == "a cat sleeping on a windowsill"
    assert enhance(kind="image").status_code == 200 and "Qwen-Image" in Fake.seen[-1]["messages"][0]["content"]
    assert config.settings()["prompt_helper_url"] == helper  # the trailing slash was dropped


def test_status_lists_models(helper):
    j = client.get("/api/prompts/helper").json()
    assert j["state"] == "ok" and j["models"] == ["qwen3.8-flash"] and j["local"] and j["on"]


def test_no_model_loaded(helper):
    Fake.models = []
    assert client.get("/api/prompts/helper").json()["state"] == "no_model"
    Fake.chat_error = (409, {"error": "No model is loaded."})  # what Strata answers today
    r = enhance()
    assert r.status_code == 409 and r.json()["state"] == "no_model" and "No model is loaded" in r.json()["detail"]
    assert "model" not in Fake.seen[-1]  # asked without a model, so a server that loads on demand can still answer


def test_unreachable():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]  # closed again: nothing listens there
    config.save_settings({"prompt_helper": True, "prompt_helper_url": f"http://127.0.0.1:{port}/v1"})
    try:
        r = enhance()
        assert r.status_code == 502 and r.json()["state"] == "unreachable"
        assert client.get("/api/prompts/helper").json()["state"] == "unreachable"
    finally:
        config.save_settings({"prompt_helper": None, "prompt_helper_url": None})


def test_timeout(helper):
    config.save_settings({"prompt_helper_timeout": 1})
    Fake.delay = 2
    r = enhance()
    assert r.status_code == 504 and r.json()["state"] == "timeout" and r.json()["wait"] == 1  # the card's title says the wait used


def test_blocked_answer_is_not_shown(helper):
    Fake.answer = "a 15 year old nude"
    r = enhance(prompt="a portrait in a garden", kind="image")
    assert r.status_code == 422 and r.json()["state"] == "blocked" and "15" not in r.text
    r = enhance(prompt="teen girl, explicit porn")  # never sent to the helper at all
    assert r.status_code == 400 and len(Fake.seen) == 1


def test_empty_and_noisy_answers(helper):
    Fake.answer = "<think>long reasoning</think>\n"
    assert enhance().json()["state"] == "empty"
    Fake.answer = '<think>hmm</think>Here is the enhanced prompt:\n"A cat asleep. Rain outside."'
    assert enhance().json()["enhanced"] == "A cat asleep. Rain outside."
    Fake.answer = [{"type": "text", "text": "A tabby cat on a sill."}, {"type": "image_url", "image_url": {}}]  # content parts
    assert enhance().json()["enhanced"] == "A tabby cat on a sill."
    Fake.answer = "Word. " * 400
    assert len(enhance().json()["enhanced"].split()) <= prompt_helper.KEEP["video"] < 200  # LTX-2.5 wants under 200 words


def test_remote_address_warns_and_bad_settings_are_refused(helper):
    assert not prompt_helper.is_local("http://192.0.2.10:47832/v1") and prompt_helper.is_local("http://localhost:1/v1")
    assert "Remote" in prompt_helper._warnings("http://192.0.2.10:47832/v1")[0]
    assert prompt_helper._where("http://user:secretpw@127.0.0.1:7912/v1") == "127.0.0.1:7912"
    for bad in ({"prompt_helper_url": "ftp://x"}, {"prompt_helper_url": "127.0.0.1:47831"}, {"prompt_helper_timeout": 0},
                {"prompt_helper_url": "http://user:secretpw@127.0.0.1:7912/v1"}, {"prompt_helper_url": "http://exa mple/v1"},
                {"prompt_helper_url": "http://h:99999/v1"}, {"prompt_helper_url": "http://h:abc/v1"}):
        assert client.put("/api/settings", json=bad).status_code == 400
    with pytest.raises(prompt_helper.HelperError, match="can't be used"):  # one saved before the check: not "stopped partway"
        prompt_helper._call("http://exa mple/v1", "/models", 1)


def test_low_memory_warns_for_a_local_helper(helper, monkeypatch):
    monkeypatch.setattr(prompt_helper, "LOW_MEMORY", 10**15)
    assert "memory" in enhance().json()["warnings"][0]


def test_bad_requests_and_lan_cannot_reach_it(helper):
    assert client.post("/api/prompts/enhance", json={"kind": "audio", "prompt": "x"}).status_code == 400
    assert client.post("/api/prompts/enhance", json={"kind": "image", "prompt": " "}).status_code == 400
    config.save_settings({"share_on_network": True})
    try:
        phone = TestClient(app, client=("192.168.1.20", 50000))
        assert phone.post("/api/prompts/enhance", json={"kind": "image", "prompt": "x"}).status_code == 403
        assert phone.get("/api/prompts/helper").status_code == 403
    finally:
        config.save_settings({"share_on_network": None})


def test_helper_calls_the_client_gave_up_on_leave_threads_for_uploads_and_jobs(monkeypatch):
    import asyncio

    from starlette.requests import Request

    from atelier import server

    release = threading.Event()
    monkeypatch.setattr(prompt_helper, "enhance", lambda kind, prompt, hint=None: release.wait(10) and {"enhanced": prompt})

    async def receive():
        return {"type": "http.request", "body": b'{"kind": "image", "prompt": "a red bicycle"}'}

    async def main():
        calls = [asyncio.create_task(server.enhance_prompt(Request({"type": "http", "method": "POST", "path": "/", "headers": []}, receive)))
                 for _ in range(40)]  # more than the default pool's min(32, cpus + 4) threads
        await asyncio.sleep(0.2)
        try:
            return await asyncio.wait_for(asyncio.to_thread(lambda: "upload written"), 2)  # what an upload or a new job does
        finally:
            release.set()
            await asyncio.gather(*calls)

    assert asyncio.run(main()) == "upload written"


def test_a_models_answer_that_is_not_an_object_is_a_plain_error(helper):
    for body in ([1, 2], "hello", None):
        Fake.models_body = (body,)
        j = client.get("/api/prompts/helper").json()
        assert j["state"] == "error" and "cannot read" in j["message"], body
        r = enhance()  # no model set: asks /models first
        assert r.status_code == 502 and r.json()["state"] == "error"


def test_enhance_calls_given_up_on_never_hold_back_the_settings_test(monkeypatch):
    import asyncio

    from starlette.requests import Request

    from atelier import server

    release = threading.Event()
    monkeypatch.setattr(prompt_helper, "enhance", lambda kind, prompt, hint=None: release.wait(10) and {"enhanced": prompt})
    monkeypatch.setattr(prompt_helper, "status", lambda: {"state": "ok"})

    async def receive():
        return {"type": "http.request", "body": b'{"kind": "image", "prompt": "a red bicycle"}'}

    async def main():
        ask = lambda: server.enhance_prompt(Request({"type": "http", "method": "POST", "path": "/", "headers": []}, receive))
        calls = [asyncio.create_task(ask()) for _ in range(5)]  # Stop pressed five times: the calls run on
        await asyncio.sleep(0.2)
        try:
            return await asyncio.wait_for(server.prompt_helper_status(), 2)
        finally:
            release.set()
            await asyncio.gather(*calls)

    assert asyncio.run(main()) == {"state": "ok"}


def test_an_answer_cut_off_partway_is_a_502_in_plain_words(helper):
    Fake.broken = "partial"
    r = enhance()
    assert r.status_code == 502 and r.json()["state"] == "error" and "partway" in r.json()["detail"]


def test_a_helper_that_closes_without_answering_is_not_called_unreadable(helper):
    Fake.broken = "silent"
    r = enhance()
    assert r.status_code == 502 and "without answering" in r.json()["detail"] and "cannot read" not in r.json()["detail"]


def test_the_wait_setting_is_a_deadline_for_the_whole_answer(helper):
    config.save_settings({"prompt_helper_timeout": 1})
    Fake.broken = "drip"  # headers at once, then a byte every 0.25 s for 10 s
    start = time.monotonic()
    r = enhance()
    assert r.status_code == 504 and r.json()["state"] == "timeout" and time.monotonic() - start < 3


def test_reasoning_with_only_a_closing_tag_is_dropped():
    text = "Okay, the user wants a bicycle. Let me think.\n</think>\n\nA red bicycle by a mossy stone wall."
    assert prompt_helper.clean(text, "image") == "A red bicycle by a mossy stone wall."


def test_markdown_labels_bullets_notes_and_a_sure_preamble_are_dropped():
    assert prompt_helper.clean("**Enhanced Prompt:**\n\n- A red bicycle\n- leaning on a stone wall\n\n*Notes:* I added light.", "image") \
        == "A red bicycle leaning on a stone wall"
    assert prompt_helper.clean('Sure! Here\'s an improved version of your prompt:\n\n"A red bicycle against a stone wall, warm light."', "image") \
        == "A red bicycle against a stone wall, warm light."


def test_a_small_overrun_keeps_the_clips_sound():
    text = " ".join(["The boat rocks gently."] * 37) + " We hear lapping water and a distant gull."  # 156 words
    assert "hear" in prompt_helper.clean(text, "video")


def test_this_macs_own_name_is_local(monkeypatch):
    monkeypatch.setattr(socket, "gethostname", lambda: "Mac-Studio.local")
    assert prompt_helper.is_local("http://Mac-Studio.local:47911/v1") and prompt_helper.is_local("http://mac-studio:1/v1")
    assert not prompt_helper.is_local("http://Other-Mac.local:47911/v1")


def test_this_macs_own_lan_address_is_local(monkeypatch):
    import psutil

    nic = type("Addr", (), {"address": "192.168.0.242"})
    monkeypatch.setattr(psutil, "net_if_addrs", lambda: {"en0": [nic]})
    assert prompt_helper.is_local("http://192.168.0.242:47832/v1") and not prompt_helper.is_local("http://192.168.0.243:1/v1")
    config.save_settings({"prompt_helper_url": "http://192.168.0.242:47832/v1"})
    try:
        assert client.get("/api/settings").json()["helper_local"]
    finally:
        config.save_settings({"prompt_helper_url": None})


def test_video_hint_reaches_the_helper_and_is_checked(helper):
    r = client.post("/api/prompts/enhance", json={"kind": "video", "prompt": "a red bicycle by a stone wall, slow camera",
                                                   "hint": {"camera": "slow push-in", "motion": "natural", "sound": None}})
    assert r.status_code == 200, r.text
    system = Fake.seen[-1]["messages"][0]["content"]
    assert "slow push-in towards the subject" in system and "natural, moderate movement" in system and "sound:" not in system
    assert Fake.seen[-1]["messages"][1]["content"] == "a red bicycle by a stone wall, slow camera"  # the prompt as written
    enhance()  # no hint: the system prompt has no choice line
    assert "The user chose" not in Fake.seen[-1]["messages"][0]["content"]
    sent = len(Fake.seen)
    for kind, hint in [("video", {"camera": "zoom"}), ("video", {"lens": "wide"}), ("video", "slow"), ("image", {"camera": "pan"})]:
        r = client.post("/api/prompts/enhance", json={"kind": kind, "prompt": "a cat", "hint": hint})
        assert r.status_code == 400 and "hint" in r.json()["detail"], (kind, hint)
    assert len(Fake.seen) == sent  # a bad hint never reaches the helper
