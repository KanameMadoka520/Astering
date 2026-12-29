"""Probe SIGTERM after a local MCP tool has committed but before its acknowledgement."""

import argparse
from contextlib import contextmanager, ExitStack
from hashlib import file_digest
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
from secrets import token_hex
import signal
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

import requests

from browser_env import browser_env
from database_http import certificate
from mcp_stateful import CHATS, CONNECTIONS, PEER, model_code
from private_fixture import private_peer
from private_mcp import BASE as MCP_BASE
from private_models import BASE as MODEL_BASE, DOMAIN as MODEL_DOMAIN, SETTINGS
from restore import ROOT, candidate_binary, database, dump, lab, out, restore, verify_lab
from roundtrip import clients
from stop_live_work import elapsed_ms, interrupted, sigterm, wait_for
from traffic_http import config, sql

DOMAIN = "billing.example.invalid"
IDENTITY = "approved-synthetic-write"
CASES = ("acknowledged", "ack-lost", "ack-truncated")
HOLD = 0.45
PROMPT = "Review the synthetic write."


def peer_source():
    code = PEER.read_text().replace("import ssl\n", "import ssl\nimport socket\nimport sqlite3\n", 1)
    head = '''TOKEN = Path("token").read_text()
with sqlite3.connect("/ledger/commits.sqlite") as ledger:
    ledger.execute("PRAGMA synchronous=FULL")
    ledger.execute("CREATE TABLE writes(id INTEGER PRIMARY KEY, label TEXT NOT NULL)")
'''
    code = code.replace('TOKEN = Path("token").read_text()\n', head, 1)
    before_reply = f'''            with sqlite3.connect("/ledger/commits.sqlite") as ledger:
                ledger.execute("PRAGMA synchronous=FULL")
                ledger.execute("INSERT INTO writes(label) VALUES (?)", ({IDENTITY!r},))
            print("write-committed")
            deadline = time.monotonic() + 16
            while (mode := Path("mode").read_text()) == "hold":
                if time.monotonic() >= deadline:
                    raise TimeoutError("fixture still holding the completed write")
                time.sleep(.025)
            if mode in ("lose", "truncate"):
                if mode == "truncate":
                    payload = json.dumps({{"jsonrpc": "2.0", "id": data["id"],
                        "result": {{"content": [{{"type": "text", "text": text}}]}}}}).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload[:len(payload) // 2])
                    self.wfile.flush()
                    print("ack-body-truncated")
                else:
                    print("ack-connection-closed")
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            assert mode == "ack"
'''
    assert code.count('            print("commit")\n') == 1
    code = code.replace('            print("commit")\n', before_reply, 1)
    before = '            self.reply(200, {"content": [{"type": "text", "text": text}]}, data["id"])\n'
    assert code.count(before) == 1
    return code.replace(before, before + '''            if params["name"] == "commit":
                print("ack-delivered")
''', 1)


@contextmanager
def mcp_peer(work, token):
    # Keep the TLS program and token read-only. Only the standalone provider
    # gets a writable mount, containing its independently committed ledger.
    files = work / "peer"
    files.mkdir()
    ledger = work / "ledger"
    ledger.mkdir()
    certificate(work, work, "ca", "Synthetic MCP shutdown CA",
                "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign")
    certificate(work, work, "server", "Synthetic MCP shutdown",
                f"basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:{DOMAIN}")
    for name in ("server.crt", "server.key"):
        (files / name).write_bytes((work / name).read_bytes())
    (files / "peer.py").write_text(peer_source())
    (files / "token").write_text(token)
    mode = files / "mode"
    mode.write_text("hold")
    container = out("docker", "run", "--rm", "--pull", "never", "-d", "--network", lab["NETWORK"],
                    "--read-only", "--memory=96m", "--cap-drop=ALL", "--security-opt=no-new-privileges",
                    "-v", str(files) + ":/test:ro", "-v", str(ledger) + ":/ledger", "-w", "/test",
                    "python:3.12.16-slim-bookworm", "python", "-Bu", "peer.py")
    try:
        def events():
            result = subprocess.run(["docker", "logs", container], check=True, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, text=True, timeout=5)
            return result.stdout.splitlines()

        def rows():
            uri = (ledger / "commits.sqlite").as_uri() + "?mode=ro"
            with sqlite3.connect(uri, uri=True) as db:
                return db.execute("SELECT id, label FROM writes ORDER BY id").fetchall()

        def release(value):
            temporary = mode.with_suffix(".next")
            temporary.write_text(value)
            temporary.replace(mode)

        wait_for(lambda: events() == ["ready"], 10, "isolated MCP fixture did not start")
        address = lab["address"](container)
        assert ip_address(address).is_private
        yield address, rows, events, release
    finally:
        subprocess.run(["docker", "stop", "-t", "2", container], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)


@contextmanager
def backend(db, files, binary, model, mcp, web=None):
    settings = config(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps([model]),
                      MCP_PRIVATE_UPSTREAM=json.dumps(mcp), WEBHOOKS_ENABLED="false")
    address = settings["ASTERING_SERVICE_INTERFACE"]
    assert re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]{2,4}", address)
    site = "http://" + address
    settings["ASTERING_SERVICE_PUBLICURL"] = site + "/"
    if web is not None:
        settings["ASTERING_WEB_ROOT"] = str(web)
    port = int(address.split(":")[1])
    child = subprocess.Popen([binary], env=settings, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        with requests.Session() as session:
            session.trust_env = False

            def ready():
                assert child.poll() is None, ("Rust startup", child.returncode)
                try:
                    response = session.get(site + "/ready", allow_redirects=False, timeout=.25)
                    return response.status_code == 200
                except requests.RequestException:
                    return False

            wait_for(ready, 10, "Rust readiness")
        yield site + "/api", child, port
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=8)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=3)


def receipt(turn, op_id):
    operations = [op for op in turn["result"]["operations"] if op["id"] == op_id]
    operation, = operations
    return {"id": turn["id"], "request_id": turn["request_id"], "status": turn["status"],
            "retryable": turn.get("retryable", False), "resume_policy": turn.get("resume_policy", ""),
            "error_code": turn["result"].get("error_code", ""), "reply": turn["result"].get("reply", ""),
            "operation": {key: operation.get(key, "") for key in ("id", "status", "error_code", "message")}}


def only_turn(chat, request_id):
    turn, = chat["turns"]
    assert turn["request_id"] == request_id
    return turn


def stream(base, path, owner, op_id):
    # Request the exact delta-v1 SSE protocol used by the browser. At reconnect
    # the first frame is a full snapshot, even after the original socket is gone.
    with owner.get(base + "/v2" + path + "/events", headers={
        "Accept": "text/event-stream; vikunja-events=delta-v1",
    }, stream=True, timeout=6) as response:
        assert response.status_code == 200 and response.headers["Content-Type"].startswith("text/event-stream")
        event = None
        for line in response.iter_lines(decode_unicode=True):
            if line.startswith("event: "):
                event = line[7:]
            elif line.startswith("data: "):
                packet = json.loads(line[6:])
                assert event == "snapshot" and packet["revision"] == 1
                return receipt(packet["snapshot"]["turn"], op_id)
    raise AssertionError("the reconnected client received no SSE snapshot")


def browser_check(base, path, mode, output):
    parameters = {"base": base.removesuffix("/api"), "chat": path.rsplit("/", 1)[1],
                  "password": os.environ["LAB_LOGIN"], "output": str(output),
                  "acknowledged": mode == "acknowledged"}
    result = subprocess.run(["node", "tests/stop-mcp.mjs"], cwd=ROOT / "web", text=True,
                            input=json.dumps(parameters), stdout=subprocess.PIPE,
                            env=browser_env(Path(os.environ["ASTERING_LAB_DIR"]), "chromium"), timeout=28)
    assert result.returncode == 0, ("browser recovery", result.returncode)
    return json.loads(result.stdout)


def exercise(db, work, binary, mode, evidence, web, screenshots):
    for directory in ("app-files", "mcp", "model"):
        (work / directory).mkdir()
    files = work / "app-files"
    result = subprocess.run([binary, "migrate", "up"], env=config(db, files), timeout=30,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert result.returncode == 0, ("isolated migration", result.returncode)
    uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    model_key, mcp_key = token_hex(24), token_hex(24)
    remote = str(uuid4())
    model_root, mcp_root = work / "model", work / "mcp"
    code = model_code()
    entry = "        request = json.loads(raw)\n"
    assert code.count(entry) == 1
    code = code.replace(entry, entry + '        print("model-request")\n', 1)
    with (
        private_peer(model_root, MODEL_DOMAIN, code, {"token": model_key.encode(), "remote": remote.encode()})
        as (model_ip, model_events, _),
        mcp_peer(mcp_root, mcp_key) as (mcp_ip, rows, events, release),
    ):
        model = dict(user_id=uid, connection_id="model", protocol="openai-chat", base_url=MODEL_BASE,
                     address=model_ip, ca_pem=(model_root / "ca.crt").read_text())
        mcp = dict(user_id=uid, connection_id=remote, url=MCP_BASE, address=mcp_ip,
                   ca_pem=(mcp_root / "ca.crt").read_text())
        request = dict(message=PROMPT, request_id=str(uuid4()), mode="write", approval="review",
                       search_mode="off", timeout_seconds=18, allow_delete=True, mcp_server_ids=[remote])
        with backend(db, files, binary, model, mcp) as (base, child, port), ExitStack() as stack:
            req, owner, other = clients(base, ("mapper", "reader"))
            stack.enter_context(owner)
            stack.enter_context(other)
            target = dict(id=remote, name="Synthetic local ledger", url=MCP_BASE, transport="streamable_http",
                          preset="custom", api_key=mcp_key, enabled=True, read_tools=["remember", "lookup"],
                          allow_write=True, allow_delete=True)
            req(CONNECTIONS, dict(revision=0, connections=[target]), method="PUT")
            profile = dict(id="model", name="Synthetic text", model="lab-text", kind="chat",
                           protocol="openai-chat", base_url=MODEL_BASE, api_key=model_key)
            req(SETTINGS, dict(connections=[profile], assistant="model"))
            path = CHATS + "/" + req(CHATS, {"title": "MCP stop fixture"}, status=201)["id"]
            req(path, who=other, status=404)
            initial = only_turn(req(path + "/messages", request, status=201), request["request_id"])

            def waiting():
                current = only_turn(req(path), request["request_id"])
                return current if current["status"] == "awaiting_approval" else None

            pending = wait_for(waiting, 8, "no real external operation for review")
            assert pending["id"] == initial["id"] and not rows()
            op = pending["result"]["pending"]["id"]
            approval = {"turn_id": pending["id"], "operation_id": op, "decision": "approve"}
            req(path + "/review", approval, who=other, status=404)
            try:
                started = only_turn(req(path + "/review", approval, status=201), request["request_id"])
                evidence["review_http"] = 201
                assert started["id"] == pending["id"] and started["status"] == "running"
                wait_for(lambda: "write-committed" in events(), 8, "MCP peer did not commit the write")
                evidence["ledger_before_signal"] = rows()
                assert evidence["ledger_before_signal"] == [(1, IDENTITY)]
                held = receipt(only_turn(req(path), request["request_id"]), op)
                evidence["held"] = held
                assert held["status"] == "running" and held["operation"]["status"] == "running", held
                assert "ack-delivered" not in events() and "ack-connection-closed" not in events()
                # All HTTP requests ahead of SIGTERM are complete. No SSE
                # client at the old endpoint can keep the process alive.
                since = sigterm(child, port)
                evidence["listener_closed_ms"] = elapsed_ms(since)
                time.sleep(HOLD)
                evidence["alive_while_held"] = child.poll() is None
            finally:
                release({"acknowledged": "ack", "ack-lost": "lose", "ack-truncated": "truncate"}[mode])
            evidence["released_ms"] = elapsed_ms(since)
            evidence["exit_code"] = child.wait(timeout=10)
            evidence["exit_observed_ms"] = elapsed_ms(since)
        evidence["events_after_exit"] = events()
        evidence["model_events_after_exit"] = model_events()

        with backend(db, files, binary, model, mcp, web) as (base, _, _), ExitStack() as stack:
            req, owner, other = clients(base, ("mapper", "reader"))
            stack.enter_context(owner)
            stack.enter_context(other)
            req(path, who=other, status=404)
            req(path + "/events", who=other, status=404)
            saved = receipt(only_turn(req(path), request["request_id"]), op)
            evidence["restart"] = saved
            evidence["reconnected_sse"] = stream(base, path, owner, op)
            for decision in ("approve", "retry"):
                req(path + "/review", {**approval, "decision": decision}, status=409)
            evidence["repeated_review_and_retry"] = [409, 409]
            existing = only_turn(req(path + "/messages", request, status=201), request["request_id"])
            assert receipt(existing, op) == saved
            time.sleep(HOLD)
            assert receipt(only_turn(req(path), request["request_id"]), op) == saved
            evidence["ledger_after_reconnect"] = rows()
            assert evidence["ledger_after_reconnect"] == [(1, IDENTITY)]
            assert events() == evidence["events_after_exit"] and model_events() == evidence["model_events_after_exit"]
            evidence["duplicate_request_returned_original"] = True
            if web is not None and mode != "ack-lost":
                evidence["browser"] = browser_check(base, path, mode, screenshots / (mode + ".png"))
                assert rows() == [(1, IDENTITY)] and events() == evidence["events_after_exit"]
                assert model_events() == evidence["model_events_after_exit"]

    assert evidence["exit_code"] == 0 and evidence["alive_while_held"]
    assert evidence["events_after_exit"].count("write-committed") == 1
    assert saved["id"] == held["id"] and saved["operation"]["id"] == op
    visible = evidence["reconnected_sse"]
    assert visible["status"] == saved["status"] and visible["operation"] == saved["operation"]
    assert visible["error_code"] == saved["error_code"] and visible["reply"] == saved["reply"]
    assert not saved["retryable"] and not visible["retryable"]
    if mode == "acknowledged":
        assert evidence["events_after_exit"].count("ack-delivered") == 1
        assert saved["status"] == "completed" and saved["operation"]["status"] == "succeeded", saved
        assert saved["reply"] == "Synthetic write confirmed." and not saved["error_code"], saved
    else:
        fault = "ack-connection-closed" if mode == "ack-lost" else "ack-body-truncated"
        assert evidence["events_after_exit"].count(fault) == 1
        assert "ack-delivered" not in evidence["events_after_exit"]
        assert saved["status"] == "failed" and saved["error_code"] == "WRITE_UNCERTAIN", saved
        assert (saved["operation"]["status"], saved["operation"]["error_code"]) == ("unknown", "WRITE_UNCERTAIN"), saved
        assert "Synthetic write confirmed." not in saved["reply"], saved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--case", action="append", choices=CASES)
    parser.add_argument("--web", type=Path, help="also inspect the recovered conversation using a frozen Svelte build")
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    directory = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = args.evidence.resolve()
    assert evidence.is_relative_to(directory) and re.fullmatch(r"stop-mcp-[a-zA-Z0-9-]+", evidence.name)
    web = args.web.resolve(strict=True) if args.web is not None else None
    if web is not None:
        assert web.is_relative_to(directory) and (web / ".vite/manifest.json").is_file()
        assert not any(path.is_symlink() for path in web.rglob("*"))
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target") and binary.name == "astering"
    evidence.mkdir()
    with binary.open("rb") as source:
        (evidence / "profile.txt").write_text(f"{binary.parent.name} {file_digest(source, 'sha256').hexdigest()}\n")
    if web is not None:
        with (web / ".vite/manifest.json").open("rb") as manifest:
            (evidence / "web.txt").write_text(f"{web.name} {file_digest(manifest, 'sha256').hexdigest()}\n")
    failures = []
    with TemporaryDirectory(dir=directory) as work:
        root = Path(work)
        archive = root / "reference.dump"
        digest = dump("reference", archive)
        for index, mode in enumerate(args.case or CASES):
            own = root / str(index)
            own.mkdir()
            record = {}
            print("START", mode)
            try:
                with database("a") as db:
                    restore(db, archive, digest)
                    exercise(db, own, binary, mode, record, web, evidence)
            except Exception as error:
                failures.append(mode)
                record["failure"] = type(error).__name__
                if isinstance(error, (AssertionError, TimeoutError)):
                    record["detail"] = str(error)
                else:
                    raise
            finally:
                (evidence / (mode + ".json")).write_text(json.dumps(record, indent=2) + "\n")
                (evidence / (mode + ".exit")).write_text("1\n" if mode in failures else "0\n")
            print("FAIL" if mode in failures else "PASS", mode, json.dumps(record))
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
