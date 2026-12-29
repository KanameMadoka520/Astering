"""Probe real Rust SIGTERM while accepted notebook and speech work is still in flight."""

import argparse
from contextlib import contextmanager, ExitStack
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
from secrets import token_hex
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

import requests

from private_fixture import private_peer
from private_models import BASE as SPEECH_BASE, DOMAIN as SPEECH_DOMAIN, SETTINGS
from private_realtime import CHECKSUM, PACKAGE, PEER, TEXT, pcm, wire
from restore import ROOT, candidate_binary, database, dump, restore, verify_lab
from traffic_http import config, sql

CASES = ("organization", "note", "dictation", "idle-events", "first-frame")
ORGANIZER = "notebook-organizer"
MODEL_DOMAIN = "notebook-model.example.invalid"
MODEL_BASE = f"https://{MODEL_DOMAIN}:8443/v1"
MODEL_PEER = Path(__file__).with_name("notebook") / "organization_peer.py"
ORIGINAL = "fixture-tide was inspected before the meeting."
RESULT = "# Notes from fixture-tide\n\nReview the tide observations before deciding."
VOICE = "shutdown-transcription"
HELD = 0.45


def api(site, path, token=None, body=None, status=200):
    with requests.Session() as session:
        session.trust_env = False
        headers = {"Origin": site}
        if token:
            headers["Authorization"] = "Bearer " + token
        result = session.request(
            "GET" if body is None else "POST", site + "/api/v2" + path,
            json=body, headers=headers, allow_redirects=False, timeout=5,
        )
        assert result.status_code == status, (path, status, result.status_code)
        return result.json() if result.content else None


def login(site, name="mapper"):
    return api(site, "/login", body={"username": name, "password": os.environ["LAB_LOGIN"]})["token"]


def wait_for(predicate, seconds, failure):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if (result := predicate()):
            return result
        time.sleep(0.03)
    raise TimeoutError(failure)


def interrupted(signum, _frame):
    raise SystemExit(128 + signum)


@contextmanager
def process(db, files, binary, rules=()):
    settings = config(db, files)
    if rules:
        settings["ASTERING_MODEL_PRIVATE_UPSTREAMS"] = json.dumps(rules)
    address = settings["ASTERING_SERVICE_INTERFACE"]
    assert re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]{2,4}", address)
    site = "http://" + address
    settings["ASTERING_SERVICE_PUBLICURL"] = site + "/"
    port = int(address.split(":")[1])
    child = subprocess.Popen([binary], env=settings, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        def healthy():
            assert child.poll() is None, ("isolated Rust startup", child.returncode)
            with requests.Session() as session:
                session.trust_env = False
                try:
                    return session.get(site + "/ready", allow_redirects=False, timeout=0.25).status_code == 200
                except requests.RequestException:
                    return False

        wait_for(healthy, 10, "isolated Rust readiness")
        yield site, child, port
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=8)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=3)


def sigterm(child, port):
    assert child.poll() is None
    since = time.monotonic()
    child.send_signal(signal.SIGTERM)

    def listener_closed():
        with socket.socket() as test:
            test.settimeout(0.15)
            return test.connect_ex(("127.0.0.1", port)) != 0

    wait_for(listener_closed, 2, "listener still accepting after SIGTERM")
    return since


def release_after_shutdown(child, port, gate, release, evidence, idle_socket=None):
    try:
        since = sigterm(child, port)
        if idle_socket:
            evidence["idle_close_before_release"] = received_close(idle_socket, since, 1)
        time.sleep(HELD)
        evidence["alive_while_provider_held"] = child.poll() is None
    finally:
        gate.write_text(release)
    evidence["provider_released_ms"] = elapsed_ms(since)
    return since


def elapsed_ms(since):
    return round((time.monotonic() - since) * 1000)


def exit_status(child, since, evidence, limit=8):
    evidence["exit"] = child.wait(timeout=limit)
    evidence["exit_observed_ms"] = elapsed_ms(since)
    assert evidence["exit"] == 0


@contextmanager
def provider(work, owner, wheel, organization=False):
    root = work / "provider"
    root.mkdir()
    key = token_hex(24)
    if organization:
        domain, base, cid, protocol = MODEL_DOMAIN, MODEL_BASE, ORGANIZER, "openai-chat"
        program, docs = MODEL_PEER, {"token": key.encode()}
        connection = dict(kind="chat", context_window=8192, max_output_tokens=2048, model=ORGANIZER)
    else:
        domain, base, cid, protocol = SPEECH_DOMAIN, SPEECH_BASE, VOICE, "openai-realtime"
        program, docs = PEER, {"token": key.encode(), "library": wheel}
        connection = dict(kind="transcription", model="gpt-live-transcribe")
    with private_peer(root, domain, program.read_text(), docs) as (address, events, mode):
        rule = dict(
            user_id=owner, connection_id=cid, protocol=protocol, base_url=base, address=address,
            ca_pem=(root / "ca.crt").read_text(),
        )
        connection.update(id=cid, name="Synthetic shutdown", protocol=protocol, base_url=base, api_key=key)
        yield connection, rule, events, mode


def job_row(db, job):
    return json.loads(sql(db, f"""SELECT json_build_object(
        'status',status,'attempt',attempt,'result',result,'error',error)
        FROM aster_note_organizations WHERE id={job}"""))


def organize(db, work, binary, owner, wheel, evidence):
    files = work / "files"
    with provider(work, owner, wheel, organization=True) as (connection, rule, events, gate):
        gate.write_text("hold")
        with process(db, files, binary, [rule]) as (site, child, port):
            token = login(site)
            api(site, SETTINGS, token, {"connections": [connection], "assistant": ORGANIZER})
            note = int(api(site, "/notes", token, {"title": "Synthetic organization", "content": ORIGINAL}, 201)["id"])
            path = f"/notes/{note}/organization"
            accepted = api(site, path, token, {"source": "article", "connection_id": ORGANIZER}, 201)["job"]
            job = int(accepted["id"])
            evidence["accepted"] = accepted["status"]
            assert evidence["accepted"] == "queued"
            wait_for(lambda: any(line.startswith("tide ") for line in events()), 8, "model never received organization")
            before = api(site, path, token)["job"]
            assert before["id"] == job and before["status"] == "running" and not before.get("result")
            assert job_row(db, job)["status"] == "running"
            evidence["seen_running_without_result"] = True
            since = release_after_shutdown(child, port, gate, "release", evidence)
            exit_status(child, since, evidence)
        row = job_row(db, job)
        evidence["database_after_exit"] = {
            "status": row["status"], "attempt": row["attempt"], "exact_result": row["result"] == RESULT,
        }
        with process(db, files, binary, [rule]) as (site, _, _):
            own = api(site, path, token)["job"]
            api(site, path, login(site, "reader"), status=404)
            evidence["restart_owner_result"] = own["id"] == job and own.get("result") == RESULT
            evidence["restart_state"] = own["status"]
            assert api(site, f"/notes/{note}", token)["content"] == ORIGINAL
        evidence["upstream_requests"] = sum(line.startswith("tide ") for line in events())
        assert evidence["upstream_requests"] == 1
        assert evidence["alive_while_provider_held"], "exited while accepted organization still awaited model"
        assert row["status"] == "completed" and row["result"] == RESULT
        assert evidence["restart_owner_result"] and evidence["restart_state"] == "completed"


def frame(ws, kind, timeout=5):
    raw = json.loads(ws.recv(timeout=timeout))
    assert raw["type"] == kind, (kind, raw["type"], raw.get("code"))
    return raw


def connect_socket(site, path):
    from websockets.sync.client import connect

    return connect(
        site.replace("http://", "ws://", 1) + "/api/v2" + path,
        origin=site, proxy=None, compression=None, open_timeout=5, close_timeout=1,
    )


def authenticate_events(ws, token):
    ws.send(json.dumps(dict(action="auth", token=token)))
    assert json.loads(ws.recv(timeout=5)) == {"action": "auth.success", "success": True}


def received_close(ws, since, wait):
    from websockets.exceptions import ConnectionClosed

    try:
        ws.recv(timeout=wait)
    except ConnectionClosed as error:
        return {"code": error.rcvd.code if error.rcvd else None, "observed_ms": elapsed_ms(since)}
    except TimeoutError:
        pass
    return None


def voice_storage(db, note=None):
    where = f" WHERE note_id={note}" if note is not None else ""
    count = int(sql(db, f"SELECT count(*) FROM aster_note_segments{where}"))
    return count


def speech(db, work, binary, owner, wheel, evidence, note_recording, require_idle_close):
    from websockets.exceptions import ConnectionClosed

    files = work / "files"
    with provider(work, owner, wheel) as (connection, rule, events, gate):
        gate.write_text("hold")
        recording = str(uuid4())
        with process(db, files, binary, [rule]) as (site, child, port):
            token = login(site)
            api(site, SETTINGS, token, {"connections": [connection], "transcription": VOICE})
            options = {}
            note = None
            if note_recording:
                note = int(api(site, "/notes", token, {"title": "Synthetic recording", "content": ORIGINAL}, 201)["id"])
                options = dict(note_id=note, recording_id=recording, append_to_article=True, timezone="Asia/Shanghai")
            before = voice_storage(db, note)
            if note_recording:
                assert before == 0
            with requests.Session() as browser, ExitStack() as stack:
                browser.headers["Authorization"] = "Bearer " + token
                action = "start" if note_recording else "dictate"
                companion = None
                if note_recording and require_idle_close:
                    companion = stack.enter_context(connect_socket(site, "/ws"))
                    authenticate_events(companion, token)
                with wire(site, browser, VOICE, action, **options) as ws:
                    ready = frame(ws, "ready")
                    assert ready["sample_rate"] == 24000
                    audio = pcm(ready["sample_rate"])
                    ws.send(audio)
                    ws.send('{"action":"stop"}')
                    partial = frame(ws, "partial" if note_recording else "transcript")
                    assert partial["text"] == "星图" and not partial.get("final")
                    trace = events()
                    assert trace.count(f"commit openai {len(audio)}") == 1 and "caption openai" not in trace
                    assert voice_storage(db, note) == before
                    evidence["provider_stop_bytes"] = len(audio)
                    evidence["interim_without_final"] = True
                    since = release_after_shutdown(child, port, gate, "normal", evidence, companion)
                    segment = None
                    try:
                        final = frame(ws, "segment" if note_recording else "transcript")
                        evidence["received_final"] = True
                        evidence["final_observed_ms"] = elapsed_ms(since)
                        assert final["id"] == partial["id"]
                        if note_recording:
                            segment = final["segment"]
                            assert segment["text"] == TEXT and segment["recording_id"] == recording
                        else:
                            assert final["final"] and final["text"] == TEXT
                        done = frame(ws, "done")
                        evidence["received_done"] = True
                        evidence["done_observed_ms"] = elapsed_ms(since)
                        if note_recording:
                            assert done["diagnostics"]["saved_segments"] == 1
                        else:
                            assert done["text"] == TEXT and done["audio_duration_ms"] == 300
                    except ConnectionClosed:
                        evidence.setdefault("received_final", False)
                        evidence.setdefault("received_done", False)
                    exit_status(child, since, evidence)
                    if companion and evidence["idle_close_before_release"] is None:
                        evidence["idle_close_after_release"] = received_close(companion, since, 1)
        evidence["stored_segments"] = voice_storage(db, note)
        if note_recording:
            path = f"/notes/{note}"
            with process(db, files, binary, [rule]) as (site, _, _):
                article = api(site, path, token)
                items = api(site, path + "/segments", token)["items"]
                api(site, path, login(site, "reader"), status=404)
                assert article["content"].startswith(ORIGINAL)
                evidence["restart_segments"] = len(items)
                evidence["restart_article_appends"] = article["content"].count(TEXT)
                evidence["restart_receipt_matches"] = bool(
                    segment and len(items) == 1
                    and all(items[0][field] == segment[field] for field in ("id", "client_id", "recording_id", "text"))
                )
        trace = events()
        evidence["upstream_requests"] = trace.count("handshake openai")
        assert evidence["upstream_requests"] == 1
        assert not any(line.startswith("unexpected") for line in trace)
        assert evidence["alive_while_provider_held"], "exited while accepted speech awaited the final caption"
        assert evidence["received_final"] and evidence["received_done"]
        assert evidence["stored_segments"] == (1 if note_recording else before)
        if note_recording:
            assert evidence["restart_segments"] == evidence["restart_article_appends"] == 1
            assert evidence["restart_receipt_matches"]
            if require_idle_close:
                close = evidence["idle_close_before_release"] or evidence.get("idle_close_after_release")
                assert close and close["code"] == 1012, "missing companion event WebSocket service restart close"


def idle(db, work, binary, evidence, pending, require_idle_close):
    with process(db, work / "files", binary) as (site, child, port), ExitStack() as stack:
        token = None if pending else login(site)
        paths = ("/ws", "/notes/live", "/ai/speech/live") if pending else ("/ws",)
        sockets = [stack.enter_context(connect_socket(site, path)) for path in paths]
        if not pending:
            authenticate_events(sockets[0], token)
        else:
            time.sleep(0.10)
        evidence["sockets_open_at_signal"] = len(sockets)
        since = sigterm(child, port)
        exit_status(child, since, evidence, 6 if pending else 3)
        assert evidence["exit_observed_ms"] < (6000 if pending else 3000)
        if not pending:
            close = received_close(sockets[0], since, 1)
            evidence["close_frame"] = close
            if require_idle_close:
                assert close and close["code"] == 1012, "missing event WebSocket service restart close"


def execute(case, db, work, binary, wheel, evidence, require_idle_close):
    files = work / "files"
    files.mkdir()
    migrated = subprocess.run(
        [binary, "migrate", "up"], env=config(db, files),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30,
    )
    assert migrated.returncode == 0, ("disposable database migration", migrated.returncode)
    if case in ("idle-events", "first-frame"):
        idle(db, work, binary, evidence, pending=case == "first-frame", require_idle_close=require_idle_close)
        return
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    assert owner > 0
    if case == "organization":
        organize(db, work, binary, owner, wheel, evidence)
    else:
        speech(db, work, binary, owner, wheel, evidence, note_recording=case == "note",
               require_idle_close=require_idle_close)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--case", action="append", choices=CASES)
    parser.add_argument("--require-idle-close", action="store_true", help="require an event WebSocket close frame with code 1012")
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    output = args.evidence.resolve()
    assert output.is_relative_to(lab) and re.fullmatch(r"stop-live-[a-zA-Z0-9-]+", output.name)
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target") and binary.name == "astering"
    package = lab / PACKAGE
    wheel = package.read_bytes()
    assert sha256(wheel).hexdigest() == CHECKSUM
    sys.path.insert(0, str(package))
    output.mkdir()
    with binary.open("rb") as source:
        digest = file_digest(source, "sha256").hexdigest()
    (output / "profile.txt").write_text(f"{binary.parent.name} {digest}\n")
    failed = []
    with TemporaryDirectory(dir=lab) as temp:
        root = Path(temp)
        archive = root / "base"
        digest = dump("reference", archive)
        for case in args.case or CASES:
            evidence = {}
            work = root / case
            work.mkdir()
            print("START", case)
            try:
                with database("a") as db:
                    restore(db, archive, digest)
                    execute(case, db, work, binary, wheel, evidence, args.require_idle_close)
            except Exception as error:
                evidence["failure"] = type(error).__name__
                if isinstance(error, (AssertionError, TimeoutError)):
                    evidence["detail"] = str(error)
                failed.append(case)
            (output / (case + ".json")).write_text(json.dumps(evidence, indent=2) + "\n")
            print("FAIL" if case in failed else "PASS", case, json.dumps(evidence))
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
