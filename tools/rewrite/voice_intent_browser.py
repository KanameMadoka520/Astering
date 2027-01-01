"""Verify the voice-control model handoff in the real application, without public egress."""

import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import secrets
import socket
from socketserver import StreamRequestHandler, UnixStreamServer
import struct
import subprocess
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time

from archive_http import cli
from browser_env import browser_env
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from restore import ROOT, database, verify_lab
from traffic_http import candidate

PEER = Path(__file__).with_name("providers") / "voice_intent_peer.py"
EXPECTED = [
    "ready",
    "bounded",
    "new-panel",
    "local-id",
    "bad-response",
    "wrong-control",
    "week",
    "not-grounded",
    "temporary-files",
    "held",
    "released",
    "pending",
    "retired",
]


def observe(events, mode, done):
    # A browser request event only means that the user agent queued a request.
    # Wait for the independent TLS peer before testing cancellation.
    phases = {"wait": "held", "release": "released", "change": "pending", "finish": "retired"}
    while phases and not done.wait(0.1):
        state = mode.read_text()
        if state in phases and phases[state] in events():
            mode.with_suffix("." + phases.pop(state)).touch()


@contextmanager
def captions(work, env, settings):
    """Only script the words, keeping the browser audio graph, VAD and server stream."""
    path = work / "captions.sock"
    state = work / "caption-state"
    state.write_text("partial")
    env["VOICE_CAPTION"] = str(state)
    settings["NAVIGATION_SOCKET"] = str(path)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listen = f"127.0.0.1:{listener.getsockname()[1]}"
    settings.update(SERVICE_INTERFACE=listen, SERVICE_PUBLICURL=f"http://{listen}/")
    script = {
        "partial": "Where should I look for it?",
        "corrected": "Open drive",
        "settings": "打开语音控制设置",
        "prefix": "帮我打开。",
        "suffix": "我的网盘",
        "unclear": "得打开我上次看过的日历",
        "near": "打开笔记《研究计划》",
        "uncertain": "是这个吗？",
        "decline": "不是这个",
        "self_correction": "打开日历，不对，打开网盘。",
        "stop": "停止录音",
    }
    observed = set()
    errors = []

    class Decoder(StreamRequestHandler):
        def handle(self):
            try:
                op, n = struct.unpack("!cI", self.rfile.read(5))
                if op == b"C":
                    assert not n
                    result = b"live-x2"
                else:
                    assert op in (b"P", b"Q", b"S", b"Z")
                    assert 3200 <= n <= 480000 and n % 2 == 0
                    pcm = self.rfile.read(n)
                    assert len(pcm) == n and any(pcm)
                    stage = state.read_text()
                    assert stage in script
                    observed.add(stage)
                    result = script[stage].encode()
                self.wfile.write(struct.pack("!I", len(result)) + result)
            except Exception:
                errors.append("invalid site recognition request")

    with UnixStreamServer(str(path), Decoder) as srv:
        thread = Thread(target=srv.serve_forever)
        thread.start()
        try:
            yield
        finally:
            srv.shutdown()
            thread.join()
        assert not errors and observed == set(script)


def exercise(web, out, engine, width, early):
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert out != lab and out.is_relative_to(lab)
    out.mkdir(mode=0o700)
    env = browser_env(lab, engine)
    if early and "ASTERING_LAB_SOUND_DIR" in os.environ:
        audio = Path(os.environ["ASTERING_LAB_SOUND_DIR"]).resolve(strict=True)
        assert audio.parent == lab and audio.name.startswith("ps-") and (audio / "only").is_socket()
        env.update(PULSE_SERVER=f"unix:{audio}/only", PULSE_COOKIE=str(audio / "cookie"))
    env["VOICE_WIDTH"] = str(width)
    settings = dict(
        WEB_ROOT=str(web),
        SERVICE_ENABLEREGISTRATION="true",
        MAILER_ENABLED="false",
        WEBHOOKS_ENABLED="false",
        RATELIMIT_NOAUTHLIMIT="90",
    )
    with TemporaryDirectory(prefix="a3-voice-intent-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        user = dict(signup(), language="en")
        with candidate(db, files, **settings) as base:
            user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
        secret = secrets.token_hex(32)
        with private_peer(
            work, DOMAIN, PEER.read_text(), dict(token=secret.encode(), domain=DOMAIN.encode())
        ) as (host, events, mode):
            grants = [
                dict(
                    user_id=user["uid"],
                    connection_id=key,
                    protocol="openai-chat",
                    base_url=BASE,
                    address=host,
                    ca_pem=(work / "ca.crt").read_text(),
                )
                for key in ["navigation", "long-chat"]
            ]
            settings["MODEL_PRIVATE_UPSTREAMS"] = json.dumps(grants)
            decoding = captions(work, env, settings) if early else nullcontext()
            with decoding, candidate(db, files, **settings) as base:
                auth = call(
                    base + "/api",
                    "/login",
                    data=dict(username=user["username"], password=user["password"]),
                )["token"]
                quick = dict(
                    id="navigation",
                    name="Intent",
                    model="swift-classifier",
                    kind="chat",
                    protocol="openai-chat",
                    base_url=BASE,
                    api_key=secret,
                )
                slow = dict(quick, id="long-chat", name="Conversation", model="deep-chat")
                call(
                    base + "/api",
                    "/ai/settings",
                    token=auth,
                    data=dict(assistant=slow["id"], connections=[quick, slow]),
                )
                revision = call(base + "/api", "/ai/preferences", token=auth)["revision"]
                choice = dict(
                    id="custom-1",
                    name="Quick turns",
                    options=dict(
                        mode="read",
                        approval="smart",
                        max_rounds=2,
                        max_operations=5,
                        timeout_seconds=20,
                        connection_id=quick["id"],
                    ),
                )
                call(
                    base + "/api",
                    "/ai/preferences",
                    token=auth,
                    data=dict(revision=revision, default_profile=choice["id"], profiles=[choice]),
                )
                env["VOICE_RELEASE"] = str(mode)
                done = Event()
                observer = Thread(target=observe, args=(events, mode, done))
                observer.start()
                try:
                    scenario = "captions" if early else "live"
                    subprocess.run(
                        ["node", f"tests/voice-intent-{scenario}.mjs"],
                        cwd=ROOT / "web",
                        env=env,
                        input=json.dumps(
                            dict(base=base, users=[user], evidence=str(out), engine=engine)
                        ),
                        text=True,
                        timeout=160,
                        check=True,
                    )
                finally:
                    done.set()
                    observer.join()
                    print("TLS checkpoints", events(), flush=True)
                expected = (
                    ["ready", "preview", "preview", "preview", "reviewed", "preview"]
                    if early
                    else EXPECTED
                )
                for _ in range(40):
                    if events() == expected:
                        break
                    time.sleep(0.05)
                assert events() == expected
                print(
                    "PASS real PCM, opt-in, changed words, cancel, reuse, lost permission"
                    if early
                    else "PASS exact model selection, four-turn history, scope, cancellation and reset",
                    flush=True,
                )


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("web", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    p.add_argument("width", type=int, choices=(320, 390, 1440))
    p.add_argument("--captions", action="store_true")
    args = p.parse_args()
    exercise(
        args.web.resolve(strict=True), args.out.resolve(), args.engine, args.width, args.captions
    )
