"""Exercise MCP user settings with the real Rust application on an internal lab."""

import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
from uuid import uuid4

from browser_env import browser_env
from private_fixture import private_peer
from private_mcp import BASE
from private_mcp_tls import MOCK
from private_models import BASE as MODEL_BASE, DOMAIN as MODEL_DOMAIN, MOCK as MODEL_MOCK, SETTINGS
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

MCP = "/user/settings/tcy-ai/mcp"
REVOKE_PROMPTS = ("Hold a discovered ledger tool for permission review.", "Try the formerly trusted ledger tool.")

TOOL_TURN = """
        assert self.path == '/v1/chat/completions'
        request = json.loads(raw)
        assert request['model'] == 'lab-text' and request.get('stream')
        assert request['messages']
        messages = request['messages']
        prompts = [m['content'] for m in messages if m['role'] == 'user']
        review, revoked = %r
        prompt = prompts[-1]
        assert prompt in ('Read the synthetic ledger.', 'Try the untrusted synthetic tool.', review, revoked)
        normal = prompt == 'Read the synthetic ledger.'
        tool = 'second' if prompt == 'Try the untrusted synthetic tool.' else 'first'
        server = Path('remote').read_text()
        last = messages[-1]
        available = {t['function']['name'] for t in request.get('tools', [])}
        assert 'find_mcp_tools' in available
        delta = {'role': 'assistant'}
        finish = 'tool_calls'
        if last['role'] == 'user':
            name, args, identity = 'find_mcp_tools', {'server_id': server}, 'catalog'
            print('requested selected directory')
        elif last.get('tool_call_id') == 'catalog':
            assert server in last['content'] and tool in last['content']
            args = {'server_id': server, 'tool_name': tool, 'arguments': {}}
            name, identity = ('invoke_tool', 'selected-tool') if 'invoke_tool' in available else ('call_mcp_tool', 'selected-tool')
            if name == 'invoke_tool':
                args = {'name': 'call_mcp_tool', 'arguments': args}
            print('requested ' + tool)
        else:
            assert last.get('tool_call_id') == 'selected-tool'
            found = 'Synthetic ledger balance: 42' in last['content']
            assert found == normal
            finish = 'stop'
            answer = ('Read-only ledger confirmed.' if normal else
                      'The revoked ledger tool stayed locked.' if prompt == revoked else
                      'The untrusted tool stayed locked.')
            delta['content'] = answer
            print('verified result' if normal else 'verified refusal')
        if finish == 'tool_calls':
            delta['tool_calls'] = [{'id': identity, 'index': 0, 'type': 'function',
                                    'function': {'name': name, 'arguments': json.dumps(args)}}]
        frames = [{'choices': [{'index': 0, 'delta': delta}]},
                  {'choices': [{'index': 0, 'delta': {}, 'finish_reason': finish}]}]
        if prompt == review and last.get('tool_call_id') == 'catalog':
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            marker = {'choices': [{'index': 0, 'delta': {
                'role': 'assistant', 'content': 'The isolated model received the ledger directory.'}}]}
            self.wfile.write(b'data: ' + json.dumps(marker).encode() + b'\\n\\n')
            self.wfile.flush()
            print('waiting after directory')
            for _ in range(500):
                if Path('mode').read_text() == 'release-revocation':
                    break
                time.sleep(.04)
            else:
                raise TimeoutError('No revocation release received')
            try:
                segments = [b'data: ' + json.dumps(frame).encode() + b'\\n\\n' for frame in frames]
                self.wfile.write(b''.join(segments) + b'data: [DONE]\\n\\n')
            except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
                pass
            print('released revoked call')
        else:
            self.respond(frames, True)
        return
""".lstrip("\n") % (REVOKE_PROMPTS,)


def browser(args, base, **variables):
    params = {
        "base": base,
        "password": os.environ["LAB_LOGIN"],
        "output": str(args.out),
        "engine": args.engine,
        "width": args.width,
        "suite": args.suite,
        **variables,
    }
    sp.run(
        ["node", "tests/mcp-user-flow.mjs"],
        cwd=ROOT / "web",
        env=browser_env(Path(os.environ["ASTERING_LAB_DIR"]), args.engine),
        input=json.dumps(params),
        text=True,
        check=True,
        timeout=120,
    )


def local_app(args, db, files, **settings):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = f"127.0.0.1:{sock.getsockname()[1]}"
    return candidate(
        db, files, WEB_ROOT=str(args.web), SERVICE_INTERFACE=address,
        SERVICE_PUBLICURL=f"http://{address}/", **settings,
    )


def inbound(args, db, files):
    with local_app(args, db, files) as base:
        req, owner, other = clients(base + "/api", ("mapper", "reader"))
        project = req("/projects", {"title": "Own tool project"}, status=201)["id"]
        private = req("/projects", {"title": "Other tool project"}, status=201, who=other)["id"]
        task = req(f"/projects/{project}/tasks", {"title": "Scoped tool task"}, status=201)["id"]
        inaccessible = req(f"/projects/{private}/tasks", {"title": "Private fixture task"}, status=201, who=other)["id"]
        browser(args, base, task=task, inaccessible=inaccessible)
        assert req(f"/tasks/{task}")["title"] == "Scoped tool task"
        assert req(f"/tasks/{inaccessible}", who=other)["title"] == "Private fixture task"
        assert all(t["title"] != "Browser MCP permission proof" for t in req("/tokens")["items"])
        owner.close()
        other.close()


def external(args, db, root, files):
    user = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    key = secrets.token_hex(32)
    identity = str(uuid4())
    with private_peer(root, "billing.example.invalid", MOCK, {"token": key.encode()}) as (host, events, _):
        binding = dict(user_id=user, connection_id=identity, url=BASE, address=host, ca_pem=(root / "ca.crt").read_text())
        with local_app(args, db, files, MCP_PRIVATE_UPSTREAM=json.dumps(binding)) as base:
            req, owner, other = clients(base + "/api", ("mapper", "reader"))
            connection = dict(id=identity, url=BASE, name="Synthetic ledger", enabled=True,
                              transport="streamable_http", preset="custom", api_key=key, read_tools=["first"])
            if args.suite == "destination":
                connection.update(allow_write=True, allow_delete=True)
            saved = req(MCP, dict(revision=0, connections=[connection]), method="PUT")
            assert saved["connections"][0]["has_key"] is True
            browser(args, base, identity=identity, provider=BASE, language=args.language)
            result = req(MCP)
            assert key not in str(result) and not req(MCP, who=other).get("connections")
            if args.suite == "destination":
                (changed,) = result["connections"]
                assert changed["id"] == identity and changed["preset"] == "wallos" and changed["has_key"] is True
                assert not any(changed.get(field) for field in ("enabled", "allow_write", "allow_delete", "read_tools"))
            if args.suite == "drafts":
                ledger, wallos = result["connections"]
                assert ledger["id"] == identity and ledger["url"].endswith("/draft-target")
                assert not any(ledger.get(field) for field in ("has_key", "enabled", "allow_write", "allow_delete", "read_tools"))
                assert wallos["preset"] == "wallos" and not wallos["has_key"] and not wallos["enabled"]
            assert events() == ["ready", "initialize", "notifications/initialized", "tools/list", "tools/list", "close"]
            owner.close()
            other.close()


def legacy_drafts(args, db, files):
    from urllib.parse import urlsplit

    from arona_legacy import assert_private_containers
    from compass_flow import loopback
    from restore import old

    with old(db, files) as service:
        assert_private_containers(files)
        with loopback(urlsplit(service.removesuffix("/api"))) as base:
            req, owner = clients(base + "/api", ("mapper",))
            try:
                connection = dict(id="ledger", url=BASE, name="Synthetic ledger", enabled=False,
                                  transport="streamable_http", preset="custom", api_key=secrets.token_hex(32))
                req(MCP, dict(revision=0, connections=[connection]), method="PUT")
                env = browser_env(Path(os.environ["ASTERING_LAB_DIR"]), args.engine)
                env.update(ARONA_LEGACY_MCP_WIDTH=str(args.width), ARONA_LEGACY_MCP_LANGUAGE=args.language)
                users = [dict(username="mapper", password=os.environ["LAB_LOGIN"])]
                sp.run(
                    ["node", "tests/mcp-drafts-legacy.mjs"], cwd=ROOT / "web", env=env,
                    input=json.dumps(dict(base=base, users=users, evidence=str(args.out), engine=args.engine)),
                    text=True, check=True, timeout=100,
                )
                result = req(MCP)
                ledger, wallos = result["connections"]
                assert ledger["name"] == "Synthetic ledger" and ledger["has_key"] is True
                assert wallos["preset"] == "wallos" and not wallos["has_key"] and not wallos["enabled"]
            finally:
                owner.close()


def conversation(args, db, root, files):
    user = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    remote_id = str(uuid4())
    mcp_key, model_key = (secrets.token_hex(32) for _ in range(2))
    model_root, mcp_root = root / "model", root / "mcp"
    model_root.mkdir()
    mcp_root.mkdir()
    model_code = MODEL_MOCK.read_text()
    route = '        assert self.path == "/v1/chat/completions"\n'
    start = model_code.index(route)
    finish = model_code.index('\n\ndef check_sni', start)
    model_code = model_code[:start] + TOOL_TURN + model_code[finish:]
    mcp_code = MOCK.replace('"description":key}', '"description":key,"annotations":{"readOnlyHint":True}}')
    mcp_code = mcp_code.replace('            assert method == "tools/list"', '''            if method == 'tools/call':
                assert data['params'] == {'name': 'first', 'arguments': {}}
                result = {'content': [{'type': 'text', 'text': 'Synthetic ledger balance: 42'}]}
                payload = json.dumps({'jsonrpc': '2.0', 'id': data['id'], 'result': result}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            assert method == "tools/list"''')
    with (
        private_peer(model_root, MODEL_DOMAIN, model_code, {"token": model_key.encode(), "remote": remote_id.encode()}) as (model_ip, model_events, model_mode),
        private_peer(mcp_root, "billing.example.invalid", mcp_code, {"token": mcp_key.encode()}) as (mcp_ip, mcp_events, _),
    ):
        private_mcp = dict(user_id=user, connection_id=remote_id, url=BASE, address=mcp_ip, ca_pem=(mcp_root / "ca.crt").read_text())
        private_model = dict(user_id=user, connection_id="model", protocol="openai-chat", base_url=MODEL_BASE,
                             address=model_ip, ca_pem=(model_root / "ca.crt").read_text())
        with local_app(args, db, files, MCP_PRIVATE_UPSTREAM=json.dumps(private_mcp),
                       MODEL_PRIVATE_UPSTREAMS=json.dumps([private_model])) as base:
            req, person = clients(base + "/api", ("mapper",))
            req(MCP, dict(revision=0, connections=[
                dict(id=remote_id, name="Synthetic ledger", enabled=True, url=BASE, transport="streamable_http",
                     preset="custom", api_key=mcp_key, read_tools=["first"]),
                dict(id="template", name="Disabled Wallos", enabled=False, preset="wallos", transport="streamable_http",
                     url="https://wallos.tcymc.space/api/agent/mcp.php"),
            ]), method="PUT")
            req(SETTINGS, dict(connections=[dict(id="model", name="Synthetic text", model="lab-text", kind="chat",
                                                protocol="openai-chat", base_url=MODEL_BASE, api_key=model_key)], assistant="model"))
            chats = [req("/ai/conversations", {"title": title}, status=201)["id"] for title in ("Task tools ledger", "Separate conversation")]
            expected = ["ready", "requested selected directory", "requested first", "verified result",
                        "requested selected directory", "requested second", "verified refusal"]
            expected_calls = 1
            if args.suite == "revocation":
                expected = ["ready", "requested selected directory", "requested first", "waiting after directory",
                            "released revoked call", "requested selected directory", "requested first", "verified refusal"]
                expected_calls = 0
            try:
                browser(args, base, identity=remote_id, chats=chats, modelMode=str(model_mode), prompts=REVOKE_PROMPTS)
            except sp.CalledProcessError:
                print("Observed model checkpoints", [e for e in model_events() if e in expected], flush=True)
                print("Observed expected-protocol MCP events", len(mcp_events()), flush=True)
                raise
            assert model_events() == expected
            assert mcp_events().count("tools/call") == expected_calls and "unexpected-path" not in mcp_events()
            assert all(event in ("ready", "initialize", "notifications/initialized", "tools/list", "tools/call", "close")
                       for event in mcp_events())
            person.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("engine", choices=("chromium", "webkit", "firefox"))
    parser.add_argument("width", type=int, choices=(320, 390, 1366))
    parser.add_argument("suite", choices=("inbound", "external", "external-reproduce", "drafts", "drafts-legacy",
                                          "destination", "conversation", "revocation"))
    parser.add_argument("--language", choices=("en", "zh-CN"), default="en")
    args = parser.parse_args()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert args.out.resolve().is_relative_to(lab) and args.web.resolve().is_relative_to(lab)
    assert (args.web / "index.html").is_file() and not any(p.is_symlink() for p in args.web.rglob("*"))
    args.out.mkdir(exist_ok=False)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "seed", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        sql(db, f"UPDATE users SET language='{args.language}' WHERE username IN ('reader','mapper')")
        if args.suite == "inbound":
            inbound(args, db, files)
        elif args.suite == "drafts-legacy":
            legacy_drafts(args, db, files)
        elif args.suite in ("conversation", "revocation"):
            conversation(args, db, root, files)
        else:
            external(args, db, root, files)


if __name__ == "__main__":
    main()
