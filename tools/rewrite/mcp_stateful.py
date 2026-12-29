"""Exercise stateful MCP through real conversation APIs and internal TLS peers."""

import argparse
from contextlib import contextmanager
from ipaddress import ip_address
import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlsplit
from uuid import uuid4

from arona_legacy import assert_private_containers
from compass_flow import loopback
from private_fixture import private_peer
from private_mcp import BASE as MCP_BASE
from private_models import BASE as MODEL_BASE, DOMAIN as MODEL_DOMAIN, MOCK, SETTINGS
from restore import compose, created, database, dump, lab, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


CONNECTIONS = "/user/settings/tcy-ai/mcp"
CHATS = "/ai/conversations"
PEER = Path(__file__).with_name("providers") / "mcp_stateful_peer.py"
MODEL_TURN = '''        assert self.path == '/v1/chat/completions'
        request = json.loads(raw)
        assert request['model'] == 'lab-text' and request.get('stream')
        messages = request['messages']
        prompt = [m['content'] for m in messages if m['role'] == 'user'][-1]
        last = messages[-1]
        server = Path('remote').read_text()
        delta = {'role': 'assistant'}
        finish = 'tool_calls'
        if last['role'] == 'user':
            if prompt == 'Read without selecting any external tools.':
                print('requested an external tool without selection')
            if Path('legacy').is_file():
                name, args, identity = 'find_tools', {'query': 'mcp'}, 'local-catalog'
            else:
                name, args, identity = 'find_mcp_tools', {'server_id': server}, 'catalog'
        elif last.get('tool_call_id') == 'local-catalog':
            name, args, identity = 'find_mcp_tools', {'server_id': server}, 'catalog'
        elif last.get('tool_call_id') == 'catalog' and 'remember' in last['content']:
            name = 'call_mcp_tool'
            if prompt == 'Look up the old handle in a new run.':
                args = {'tool_name': 'lookup', 'arguments': {'handle': 'synthetic-session-handle'}}
                identity = 'lookup'
            elif prompt == 'Review the synthetic write.':
                args = {'tool_name': 'commit', 'arguments': {}}
                identity = 'commit'
            else:
                args = {'tool_name': 'remember', 'arguments': {}}
                identity = 'remember'
            args['server_id'] = server
        elif last.get('tool_call_id') == 'remember' and 'synthetic-session-handle' in last['content']:
            if prompt == 'Hold this private lookup.':
                print('holding after remember')
                for _ in range(400):
                    if Path('mode').read_text() == 'release':
                        break
                    time.sleep(.025)
                else:
                    raise TimeoutError('fixture release missing')
            name, identity = 'call_mcp_tool', 'lookup'
            args = {'server_id': server, 'tool_name': 'lookup', 'arguments': {'handle': 'synthetic-session-handle'}}
        elif last.get('tool_call_id') == 'lookup' and prompt == 'Try the expired handle twice.':
            print('requested another expired lookup')
            name, identity = 'call_mcp_tool', 'retry-lookup'
            args = {'server_id': server, 'tool_name': 'lookup', 'arguments': {'handle': 'synthetic-session-handle'}}
        else:
            finish = 'stop'
            if 'Synthetic session value verified.' in last['content']:
                delta['content'] = 'Session value confirmed.'
            elif 'Synthetic write confirmed.' in last['content']:
                delta['content'] = 'Synthetic write confirmed.'
            else:
                delta['content'] = 'Session value unavailable.'
        if finish == 'tool_calls':
            delta['tool_calls'] = [{'id': identity, 'index': 0, 'type': 'function',
                                    'function': {'name': name, 'arguments': json.dumps(args)}}]
        frames = [{'choices': [{'index': 0, 'delta': delta}]},
                  {'choices': [{'index': 0, 'delta': {}, 'finish_reason': finish}]}]
        try:
            self.respond(frames, True)
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
            pass
        return
'''


def model_code():
    code = MOCK.read_text()
    start = code.index('        assert self.path == "/v1/chat/completions"\n')
    end = code.index("\n\ndef check_sni", start)
    return code[:start] + MODEL_TURN + code[end:]


def await_value(probe, *, seconds=14):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if result := probe():
            return result
        time.sleep(.05)
    raise AssertionError("No fixture completion before the deadline")


def outcomes(turn, peer_events):
    actions = [item.get("success") for item in turn.get("result", {}).get("actions", [])]
    return dict(status=turn["status"], initialize=peer_events.count("initialize"),
                remember=peer_events.count("remember"), usable_read=peer_events.count("lookup-present"),
                unbound_read=peer_events.count("lookup-unbound"), closed=peer_events.count("close"),
                actions=actions)


@contextmanager
def legacy_app(db, work, peers):
    assert db in created and all(ip_address(host).is_private for host in peers.values())
    model, mcp, files = (work / name for name in ("model", "mcp", "files"))
    assert_private_containers(model / "peer", mcp / "peer")
    certs = work / "fixtures.pem"
    certs.write_bytes((model / "ca.crt").read_bytes() + (mcp / "ca.crt").read_bytes())
    certs.chmod(0o444)
    os.chown(files, 1000, 1000)
    override = work / "legacy.json"
    override.write_text(json.dumps(dict(services=dict(baseline=dict(
        extra_hosts=peers,
        environment=dict(SSL_CERT_FILE="/stateful-ca.pem", ASTERING_OUTGOINGREQUESTS_ALLOWNONROUTABLEIPS="true"),
        volumes=[dict(type="bind", source=str(certs), target="/stateful-ca.pem", read_only=True)],
    )))))
    container = lab["output"](
        *compose, "-f", str(override), "run", "--rm", "--pull", "never", "--no-deps", "-d",
        "-v", str(files) + ":/uploads", "-e", "ASTERING_FILES_BASEPATH=/uploads",
        "-e", "ASTERING_DATABASE_DATABASE=" + db, "baseline",
    )
    try:
        assert_private_containers(model / "peer", mcp / "peer", files)
        address = urlsplit(f'http://{lab["address"](container)}:3456')
        assert ip_address(address.hostname).is_private
        lab["wait_for_service"](address.geturl() + "/api")
        with loopback(address) as origin:
            yield origin
    finally:
        subprocess.run(["docker", "stop", "-t", "6", container], check=True, stdout=subprocess.DEVNULL)


def exercise(db, work, case, legacy=False):
    for subdir in ("files", "model", "mcp"):
        (work / subdir).mkdir()
    user = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    connection = str(uuid4())
    model_key, mcp_key = token_hex(24), token_hex(24)
    model = work / "model"
    mcp = work / "mcp"
    model_documents = {"token": model_key.encode(), "remote": connection.encode()}
    if legacy:
        model_documents["legacy"] = b"enabled"
    with (
        private_peer(model, MODEL_DOMAIN, model_code(), model_documents) as (model_ip, model_events, model_mode),
        private_peer(mcp, "billing.example.invalid", PEER.read_text(), {
            "token": mcp_key.encode(),
        }) as (mcp_ip, mcp_events, mcp_mode),
    ):
        mcp_binding = dict(user_id=user, connection_id=connection, url=MCP_BASE,
                           address=mcp_ip, ca_pem=(mcp / "ca.crt").read_text())
        model_binding = dict(user_id=user, connection_id="model", protocol="openai-chat", base_url=MODEL_BASE,
                             address=model_ip, ca_pem=(model / "ca.crt").read_text())
        runtime = (
            legacy_app(db, work, {MODEL_DOMAIN: model_ip, "billing.example.invalid": mcp_ip}) if legacy
            else candidate(db, work / "files", MODEL_PRIVATE_UPSTREAMS=json.dumps([model_binding]),
                           MCP_PRIVATE_UPSTREAM=json.dumps(mcp_binding), WEBHOOKS_ENABLED="false")
        )
        with runtime as base:
            req, actor, other = clients(base + "/api", ("mapper", "reader"))
            try:
                server = dict(id=connection, name="Synthetic session ledger", url=MCP_BASE, transport="streamable_http",
                              preset="custom", api_key=mcp_key, enabled=True, read_tools=["remember", "lookup"],
                              allow_write=True, allow_delete=True)
                req(CONNECTIONS, dict(revision=0, connections=[server]), method="PUT")
                model_config = dict(id="model", name="Synthetic text", model="lab-text", kind="chat",
                                    protocol="openai-chat", base_url=MODEL_BASE, api_key=model_key)
                req(SETTINGS, dict(connections=[model_config], assistant="model"))
                chat = CHATS + "/" + req(CHATS, {"title": "Synthetic MCP session"}, status=201)["id"]
                req(chat, who=other, status=404)
                assert not req(CONNECTIONS, who=other)["connections"]

                def send(message, mode="read", seconds=18, select_mcp=True):
                    options = dict(message=message, request_id=str(uuid4()), mode=mode,
                                   approval="review", search_mode="off", timeout_seconds=seconds,
                                   allow_delete=mode == "write")
                    if select_mcp:
                        options["mcp_server_ids"] = [connection]
                    turn = req(chat + "/messages", options, status=201)["turns"][-1]
                    assert turn["request_id"] == options["request_id"]

                def finished():
                    turn = req(chat)["turns"][-1]
                    return turn if turn["status"] != "running" else None

                if case == "normal":
                    send("Read the synthetic handle within this run.")
                    turn = await_value(finished)
                    if not legacy:
                        await_value(lambda: mcp_events().count("initialize") == mcp_events().count("close"))
                    events = mcp_events()
                    print("Observed ordinary run", outcomes(turn, events), flush=True)
                    assert turn["result"]["reply"] == "Session value confirmed."
                    assert (events.count("initialize"), events.count("remember"),
                            events.count("lookup-present")) == (1, 1, 1)
                    send("Look up the old handle in a new run.")
                    isolated = await_value(finished)
                    if not legacy:
                        await_value(lambda: mcp_events().count("close") == 2)
                    assert isolated["result"]["reply"] == "Session value unavailable."
                    assert mcp_events()[len(events):].count("lookup-unbound") == 1
                    assert mcp_events()[len(events):].count("initialize") == 1
                    if not legacy:
                        before = mcp_events()
                        send("Read without selecting any external tools.", select_mcp=False)
                        await_value(finished)
                        assert model_events().count("requested an external tool without selection") == 1
                        assert mcp_events() == before
                        print("PASS omitting the connection on a fresh turn neither opens the prior connection nor uses its tools",
                              flush=True)
                    print("PASS stateful calls share one authorized run session; a new run starts clean", flush=True)
                elif case == "expired":
                    mcp_mode.write_text("expire-after-remember")
                    send("Try the expired handle twice.")
                    turn = await_value(finished)
                    assert turn["result"]["reply"] == "Session value unavailable."
                    assert model_events().count("requested another expired lookup") == 1
                    events = mcp_events()
                    assert events.count("initialize") == 1 and events.count("ended-session") == 1
                    assert not any(e.startswith("lookup-") for e in events)
                    await_value(lambda: mcp_events().count("close-ended") == 1)
                    mcp_mode.write_text("normal")
                    send("Read the synthetic handle within this run.")
                    assert await_value(finished)["result"]["reply"] == "Session value confirmed."
                    await_value(lambda: mcp_events().count("close") == 1)
                    print("PASS remote termination blocks old session, explicit new run works once", flush=True)
                elif case in ("review", "write-timeout"):
                    send("Review the synthetic write.", mode="write", seconds=5 if case == "write-timeout" else 18)
                    pending = await_value(finished)
                    assert pending["status"] == "awaiting_approval", outcomes(pending, mcp_events())
                    await_value(lambda: mcp_events().count("close") == 1)
                    before = mcp_events()
                    assert before.count("initialize") == 1 and "commit" not in before
                    decision = dict(turn_id=pending["id"], operation_id=pending["result"]["pending"]["id"],
                                    decision="approve")
                    req(chat + "/review", decision, who=other, status=404)
                    if case == "write-timeout":
                        mcp_mode.write_text("hold-commit")
                    req(chat + "/review", decision, status=201)
                    try:
                        ended = await_value(finished)
                        events = mcp_events()
                        receipts = [row for row in ended["result"]["operations"]
                                    if row["id"] == decision["operation_id"]]
                        assert len(receipts) == 1
                        if case == "write-timeout":
                            assert "awaiting-tool-reply" in events
                            assert ended["status"] == "failed"
                            assert ended["result"]["error_code"] == "WRITE_UNCERTAIN"
                            assert (receipts[0]["status"], receipts[0]["error_code"]) == ("unknown", "WRITE_UNCERTAIN")
                        else:
                            assert ended["result"]["reply"] == "Synthetic write confirmed."
                            assert receipts[0]["status"] == "succeeded"
                        await_value(lambda: mcp_events().count("close") == 2)
                        assert mcp_events().count("initialize") == 2 and mcp_events().count("commit") == 1
                    finally:
                        mcp_mode.write_text("normal")
                    print("PASS", case, "approval uses a fresh session and delivers at most one write", flush=True)
                elif case == "timeout":
                    mcp_mode.write_text("hold-lookup")
                    send("Read the synthetic handle within this run.", seconds=5)
                    try:
                        await_value(lambda: "awaiting-tool-reply" in mcp_events())
                        ended = await_value(finished)
                        assert ended["status"] == "failed" and ended["result"]["error_code"] == "DEADLINE_EXCEEDED"
                        await_value(lambda: mcp_events().count("close") == 1)
                        assert mcp_events().count("initialize") == 1 and mcp_events().count("lookup-present") == 1
                    finally:
                        mcp_mode.write_text("normal")
                    print("PASS active lookup stops at the run deadline and does not retry", flush=True)
                else:
                    send("Hold this private lookup.")
                    await_value(lambda: "holding after remember" in model_events())
                    try:
                        before = mcp_events()
                        assert before.count("initialize") == 1 and before.count("remember") == 1
                        if case == "revoked":
                            old = req(CONNECTIONS)
                            disabled = {**old["connections"][0], "enabled": False}
                            req(CONNECTIONS, dict(revision=old["revision"], connections=[disabled]), method="PUT")
                        elif case == "model-change":
                            req(SETTINGS, dict(connections=[{**model_config, "model": "new-synthetic-model"}],
                                               assistant="model"))
                        elif case == "stopped":
                            req(chat + "/stop", {}, status=(200, 201))
                        else:
                            req("/logout", method="POST")
                            req(chat, status=401)
                            req(chat, who=other, status=404)
                    finally:
                        model_mode.write_text("release")
                    if case == "logout":
                        reopened, renewed = clients(base + "/api", ("mapper",))
                        try:
                            await_value(lambda: reopened(chat)["turns"][-1]["status"] != "running")
                            assert mcp_events() == before
                        finally:
                            renewed.close()
                    elif case == "revoked":
                        ended = await_value(finished)
                        assert ended["result"]["error_code"] == "MCP_CONNECTION_CHANGED"
                        assert mcp_events() == before
                        disabled = req(CONNECTIONS)
                        req(CONNECTIONS, dict(revision=disabled["revision"], connections=[
                            {**disabled["connections"][0], "enabled": True},
                        ]), method="PUT")
                        send("Read the synthetic handle within this run.")
                        assert await_value(finished)["result"]["reply"] == "Session value confirmed."
                        await_value(lambda: mcp_events().count("close") == 1)
                        assert mcp_events().count("initialize") == 2
                    elif case == "model-change":
                        ended = await_value(finished)
                        assert ended["status"] == "failed" and ended["result"]["error_code"] == "CONNECTION_CHANGED"
                        await_value(lambda: mcp_events().count("close") == 1)
                        assert mcp_events() == before + ["close"]
                    else:
                        ended = await_value(finished)
                        assert ended["status"] == "stopped"
                        await_value(lambda: mcp_events().count("close") == 1)
                        assert mcp_events() == before + ["close"]
                    print("PASS", case, "blocks queued tool and releases local MCP session", flush=True)
                assert "wrong-authority" not in mcp_events()
            finally:
                actor.close()
                other.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=("normal", "expired", "revoked", "model-change", "stopped",
                                         "logout", "timeout", "review", "write-timeout"))
    parser.add_argument("--legacy", action="store_true", help="compare the ordinary run on the isolated .81 app")
    args = parser.parse_args()
    if args.legacy and args.case != "normal":
        parser.error("--legacy supports only normal")
    os.umask(0o077)
    verify_lab()
    with database("a") as book, TemporaryDirectory(prefix="a3-mcp-stateful-") as temporary:
        work = Path(temporary)
        archive = work / "seed"
        restore(book, archive, dump("reference", archive))
        archive.unlink()
        exercise(book, work, args.case, args.legacy)
