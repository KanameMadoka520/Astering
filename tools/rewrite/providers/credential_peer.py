"""Private TLS model fixture. Record only synthetic slot numbers."""

import json
from pathlib import Path
import runpy


compat = runpy.run_path("common")
keys = json.loads(Path("keys").read_text())


class Peer(compat["Peer"]):
    def slot(self, route):
        assert self.headers["Host"] == "models.example.invalid:8443"
        assert self.connection.approved
        slot = keys.index(self.headers["Authorization"].removeprefix("Bearer "))
        print(f"{route} {slot}")
        return slot

    def rejected(self, slot):
        mode = Path("mode").read_text()
        if mode == "reject-scope":
            status, code = 403, "model_access_denied"
        elif mode == "normal" and slot == 0:
            status, code = 429, "credit_balance_exhausted"
        elif mode == "normal" and slot == 1:
            status, code = (401 if self.command == "GET" else 403), "invalid_api_key"
        else:
            return False
        body = json.dumps({"error": {"code": code}}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return True

    def do_GET(self):
        assert self.path == "/v1/models"
        if not self.rejected(self.slot("models")):
            self.respond({"data": [{"id": "credential-fixture"}]})

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert request["model"] == "credential-fixture"
        if self.rejected(self.slot("chat")):
            return
        streamed = request["stream"]
        message = {"role": "assistant", "content": "The connection is ready."}
        if streamed:
            frames = [
                {"choices": [{"index": 0, "delta": message}]},
                {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
            ]
            if Path("mode").read_text() == "interrupt":
                head = b"data: " + json.dumps(frames[0]).encode() + b"\n\n"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(head) + 100))
                self.end_headers()
                self.wfile.write(head)
                return
            self.respond(frames, True)
        else:
            self.respond({"choices": [{"message": message, "finish_reason": "stop"}]})


if __name__ == "__main__":
    import ssl
    from http.server import HTTPServer

    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = compat["check_sni"]
    server = HTTPServer(("0.0.0.0", 8443), Peer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready")
    server.serve_forever()
