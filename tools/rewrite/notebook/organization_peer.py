"""Synthetic OpenAI-compatible SSE endpoint for the private notebook lab."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import ssl
from threading import Lock
import time


checkpoint_lock = Lock()
checkpoint_sent = False


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        global checkpoint_sent
        length = int(self.headers.get("Content-Length", "0"))
        if (self.path != "/v1/chat/completions" or
                self.headers.get("Authorization") != "Bearer " + Path("token").read_text() or
                not 0 < length < 65536):
            return self.unexpected("request")
        body = json.loads(self.rfile.read(length))
        messages = body.get("messages") or [{}]
        content = messages[-1].get("content", "")
        markers = [marker for marker in ("tide", "ridge") if ("fixture-" + marker) in content]
        if body.get("model") != "notebook-organizer" or body.get("stream") is not True or body.get("tools"):
            return self.unexpected("format")
        if len(markers) != 1:
            return self.unexpected("source")
        size = len(content.encode())
        if size > 5880:
            return self.unexpected("size")
        marker = markers[0]
        print(marker, size, flush=True)
        source_rows = list(dict.fromkeys(re.findall(r"\bnotebook-segment-(\d{3})\.", content)))
        if source_rows:
            print("transcript-ordinals", ",".join(source_rows), flush=True)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        with checkpoint_lock:
            allow_checkpoint = Path("mode").read_text().strip() == "checkpoint" and not checkpoint_sent
            if allow_checkpoint:
                checkpoint_sent = True
        limit = time.monotonic() + 55
        while not allow_checkpoint and Path("mode").read_text().strip() != "release":
            if time.monotonic() > limit:
                return self.unexpected("release")
            time.sleep(.05)
        result = f"# Notes from fixture-{marker}\n\nReview the {marker} observations before deciding."
        delta = dict(role="assistant", content=result)
        for choice in (dict(index=0, delta=delta), dict(index=0, delta={}, finish_reason="stop")):
            data = dict(model="notebook-organizer", choices=[choice])
            self.wfile.write(("data: " + json.dumps(data) + "\n\n").encode())
            self.wfile.flush()
        self.wfile.write(b"data: [DONE]\n\n")

    def unexpected(self, stage):
        print("unexpected-" + stage, flush=True)
        self.send_error(400)


server = ThreadingHTTPServer(("0.0.0.0", 8443), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain("server.crt", "server.key")
server.socket = context.wrap_socket(server.socket, server_side=True)
print("ready", flush=True)
server.serve_forever()
