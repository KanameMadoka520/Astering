"""One accepted, detached turn must finish before the server exits on SIGTERM."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from private_fixture import private_peer
from private_models import BASE, DOMAIN, MOCK, SETTINGS
from restore import candidate_binary, database, dump, lab, old, restore, verify_lab
from roundtrip import clients
from traffic_http import config, sql

TURN = """        assert self.path == "/v1/chat/completions"
        request = json.loads(raw)
        assert request["model"] == "lab-text" and request.get("stream")
        print("received")
        deadline = time.monotonic() + 15
        while Path("mode").read_text() != "publish":
            if time.monotonic() >= deadline:
                raise TimeoutError("test controller did not publish")
            time.sleep(.025)
        delta = {"role": "assistant", "content": "Survey complete."}
        self.respond([{"choices": [{"index": 0, "delta": delta}]},
                      {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                       "usage": {"prompt_tokens": 30, "completion_tokens": 3, "total_tokens": 33}}], True)
        print("published")
"""


def source():
    mock = MOCK.read_text()
    start = mock.index('        assert self.path == "/v1/chat/completions"')
    return mock[:start] + TURN + mock[mock.index("\n\ndef check_sni", start) :]


@contextmanager
def process(db, files, rule):
    env = config(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps([rule]))
    url = f"http://{env['ASTERING_SERVICE_INTERFACE']}/api"
    child = sp.Popen([candidate_binary()], env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        lab["wait_for_service"](url)
        yield url, child
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=20)
            except sp.TimeoutExpired:
                child.kill()
                child.wait()
                raise
        assert child.returncode == 0


def verify(url, path, request_id):
    req, _, visitor = clients(url, ("mapper", "reader"))
    req(path, who=visitor, status=404)
    rows = req(path)["turns"]
    assert len(rows) == 1
    row = rows[0]
    assert row["status"] == "completed" and row["request_id"] == request_id
    assert row["result"]["reply"] == "Survey complete."


def exercise(db, work):
    files = work / "files"
    files.mkdir()
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    assert owner > 0
    key = token_hex(24)
    request_id = str(uuid4())
    with private_peer(work, DOMAIN, source(), {"token": key.encode()}) as (host, events, mode):
        rule = dict(
            user_id=owner,
            connection_id="text",
            protocol="openai-chat",
            base_url=BASE,
            address=host,
            ca_pem=(work / "ca.crt").read_text(),
        )
        with process(db, files, rule) as (url, child):
            req, _ = clients(url, ("mapper",))
            chat = dict(
                id="text",
                name="Survey",
                kind="chat",
                model="lab-text",
                protocol="openai-chat",
                base_url=BASE,
                api_key=key,
            )
            req(SETTINGS, dict(connections=[chat], assistant="text"))
            directory = "/ai/conversations"
            path = directory + "/" + req(directory, {"title": "Handover"}, status=201)["id"]
            body = dict(
                request_id=request_id,
                message="Check the survey.",
                mode="read",
                search_mode="off",
                approval="review",
                timeout_seconds=30,
            )
            row = req(path + "/messages", body, status=201)["turns"][-1]
            assert row["status"] == "running"
            try:
                deadline = time.monotonic() + 8
                while "received" not in events() and time.monotonic() < deadline:
                    time.sleep(0.1)
                assert events() == ["ready", "received"]
                child.terminate()
                time.sleep(0.45)
                alive = child.poll() is None
            finally:
                mode.write_text("publish")
            assert child.wait(timeout=10) == 0
            assert alive, "Server exited before the admitted turn could publish"
            print(
                "PASS signal arrived during inference. Admitted turn held the process until reply."
            )
        with process(db, files, rule) as (url, _):
            verify(url, path, request_id)
        with old(db, files) as url:
            verify(url, path, request_id)
        assert events() == ["ready", "received", "published"]
        print(
            "PASS Rust and .81 reread a single completed turn. No repeated inference, no access for second account."
        )


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        pg = root / "state"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        exercise(db, root)
