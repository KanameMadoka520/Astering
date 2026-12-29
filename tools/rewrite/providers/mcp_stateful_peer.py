"""Synthetic MCP server with short-lived data held only by its session ID."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import count
import json
from pathlib import Path
import ssl
import time


TOKEN = Path("token").read_text()
DOMAIN = "billing.example.invalid"
PATH = "/api/agent/mcp.php"
IDS = count(1)
SESSIONS = {}
HANDLE = "synthetic-session-handle"
TOOLS = [
    dict(name="remember", description="Get a temporary lookup handle", inputSchema={"type": "object"}),
    dict(name="lookup", description="Read using this session's handle", inputSchema={
        "type": "object", "properties": {"handle": {"type": "string"}}, "required": ["handle"],
    }),
    dict(name="commit", description="Record one synthetic write", inputSchema={"type": "object"}),
]


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def authorized(self):
        return (self.path == PATH and self.headers.get("Authorization") == "Bearer " + TOKEN
                and self.headers.get("Host") == DOMAIN + ":8443" and self.connection.checked)

    def reply(self, status, result=None, req_id=None, session=None):
        self.send_response(status)
        if session is not None:
            self.send_header("Mcp-Session-Id", session)
        if result is None:
            self.end_headers()
            return
        data = json.dumps({"jsonrpc": "2.0", "id": req_id, "result": result}).encode()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_DELETE(self):
        if not self.authorized():
            print("wrong-authority")
            return self.reply(403)
        session = self.headers.get("Mcp-Session-Id")
        if session not in SESSIONS:
            print("close-ended")
            return self.reply(404)
        del SESSIONS[session]
        print("close")
        self.reply(204)

    def do_POST(self):
        if not self.authorized():
            print("wrong-authority")
            return self.reply(403)
        size = int(self.headers["Content-Length"])
        assert 0 < size < 32768
        data = json.loads(self.rfile.read(size))
        method = data["method"]
        if method == "initialize":
            session = "fixture-" + str(next(IDS))
            SESSIONS[session] = False
            print("initialize")
            return self.reply(200, {"protocolVersion": "2025-11-25", "capabilities": {"tools": {}},
                                    "serverInfo": {"name": "Session ledger", "version": "1"}}, data["id"], session)
        session = self.headers.get("Mcp-Session-Id")
        if session not in SESSIONS:
            print("ended-session")
            return self.reply(404)
        assert self.headers["Mcp-Protocol-Version"] == "2025-11-25"
        if method == "notifications/initialized":
            return self.reply(202)
        if method == "tools/list":
            print("catalog")
            return self.reply(200, {"tools": TOOLS}, data["id"])
        assert method == "tools/call"
        params = data["params"]
        if params["name"] == "remember":
            assert params["arguments"] == {}
            SESSIONS[session] = True
            text = HANDLE
            print("remember")
            if Path("mode").read_text() == "expire-after-remember":
                del SESSIONS[session]
        elif params["name"] == "lookup":
            assert params == {"name": "lookup", "arguments": {"handle": HANDLE}}
            text = "Synthetic session value verified." if SESSIONS[session] else "Handle belongs to a different session."
            print("lookup-present" if SESSIONS[session] else "lookup-unbound")
        else:
            assert params == {"name": "commit", "arguments": {}}
            text = "Synthetic write confirmed."
            print("commit")
        hold = "hold-" + params["name"]
        if Path("mode").read_text() == hold:
            print("awaiting-tool-reply")
            until = time.monotonic() + 24
            while time.monotonic() < until and Path("mode").read_text() == hold:
                time.sleep(.025)
        try:
            self.reply(200, {"content": [{"type": "text", "text": text}]}, data["id"])
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
            pass


tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("server.crt", "server.key")


def sni(sock, name, _):
    sock.checked = name == DOMAIN


tls.sni_callback = sni
http = ThreadingHTTPServer(("0.0.0.0", 8443), Peer)
http.socket = tls.wrap_socket(http.socket, server_side=True)
print("ready")
http.serve_forever()
