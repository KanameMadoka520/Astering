"""A private TLS classifier which rejects any unexpected context, tool or secret."""

import json
from itertools import count
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import ssl
import time

TOKEN = Path("token").read_text()
DOMAIN = Path("domain").read_text()
HISTORY = [
    {"text": "Open drive", "page": "drive"},
    {"text": "Open notes", "page": "notes"},
    {"text": "Open automations", "page": "automations"},
    {"text": "Open notes", "page": "notes"},
]
REFERENCE = [
    {"text": "打开笔记里的第二篇", "page": "note"},
    {"text": "Open drive", "page": "drive"},
]
steps = count()


def answer(source):
    if source == {"now": "How about the same spot one week later?", "surface": "calendar"}:
        if next(steps) == 0:
            return "wrong-control", {"page": "board", "control": "lastColumn"}
        return "week", {"page": "calendar", "control": "nextWeek"}
    if source == {
        "now": "我记得有个 private-rare-phrase",
        "surface": "drive",
        "recent": [{"text": "Open drive", "page": "drive"}],
    }:
        return "not-grounded", {"page": "project", "subject": "Invented classification"}
    if source == {"now": "Where should I look for it?", "surface": "notes"}:
        return "preview", {"page": "calendar"}
    if source == {"now": "Where did I put that thing earlier?", "surface": "notes"}:
        return "reviewed", {"page": "calendar"}
    if source == {"now": "Where did I put that thing?", "surface": "notes", "recent": HISTORY}:
        return "bounded", {"page": "calendar"}
    if source == {"now": "Where did I put that thing?", "surface": "calendar"}:
        return "new-panel", {"page": "calendar"}
    if source == {"now": "Where did I see that earlier?", "surface": "drive", "recent": REFERENCE}:
        return "local-id", {"page": "note", "reference": 1}
    if source == {"now": "Where would you take me?", "surface": "notes"}:
        return "bad-response", {"page": "calendar", "url": "https://invalid.example/"}
    if source == {"now": "Where are the items I set aside for a while?", "surface": "notes"}:
        return "temporary-files", {"page": "driveTemporary"}
    if source == {"now": "Where should I go first?", "surface": "notes"}:
        return "held", {"page": "calendar"}
    if source == {"now": "What might I need here?", "surface": "notes"}:
        return "pending", {"page": "projects"}
    raise ValueError("unexpected source")


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        try:
            assert self.connection.approved and self.path == "/v1/chat/completions"
            assert self.headers.get("Authorization") == "Bearer " + TOKEN
            n = int(self.headers["Content-Length"])
            assert 0 < n <= 32768
            raw = self.rfile.read(n)
            request = json.loads(raw)
            assert request["model"] == "swift-classifier"
            assert not request.get("tools") and not request.get("functions")
            system, user = request["messages"]
            assert system["role"] == "system" and user["role"] == "user"
            assert "Return one small JSON object" in system["content"]
            assert b"private-fixture" not in raw
            label, intent = answer(json.loads(user["content"]))
        except Exception:
            print("unexpected request", flush=True)
            self.send_error(400)
            return
        print(label, flush=True)
        wait_for = {"held": "release", "pending": "finish"}.get(label)
        if wait_for:
            for _ in range(160):
                if Path("mode").read_text() == wait_for:
                    break
                time.sleep(0.1)
            else:
                return
        message = {"role": "assistant", "content": json.dumps(intent)}
        envelope = {"choices": [{"index": 0, "message": message, "finish_reason": "stop"}]}
        if request.get("stream"):
            frames = [
                {"choices": [{"index": 0, "delta": message}]},
                {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
            ]
            body = (
                b"".join(b"data: " + json.dumps(f).encode() + b"\n\n" for f in frames)
                + b"data: [DONE]\n\n"
            )
        else:
            body = json.dumps(envelope).encode()
        try:
            self.send_response(200)
            self.send_header(
                "Content-Type", "text/event-stream" if request.get("stream") else "application/json"
            )
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
            if not wait_for:
                raise
        if wait_for:
            print("released" if label == "held" else "retired", flush=True)


tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("server.crt", "server.key")


def check_sni(sock, name, _context):
    sock.approved = name == DOMAIN


tls.sni_callback = check_sni
http = ThreadingHTTPServer(("0.0.0.0", 8443), Peer)
http.socket = tls.wrap_socket(http.socket, server_side=True)
print("ready", flush=True)
http.serve_forever()
