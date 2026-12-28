"""Only runs inside the isolated synthetic HTTPS model container."""

from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json
import ssl
import time

TOKEN = Path("token").read_text()


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def check(self):
        assert self.headers["Host"] == "models.example.invalid:8443"
        assert self.headers["Authorization"] == "Bearer " + TOKEN
        assert self.connection.approved

    def respond(self, obj, stream=False):
        if stream:
            data = b"".join(b"data: " + json.dumps(chunk).encode() + b"\n\n" for chunk in obj)
            data += b"data: [DONE]\n\n"
        else:
            data = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if stream else "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.check()
        assert self.path == "/v1/models"
        print("catalog")
        if Path("mode").read_text() == "redirect":
            self.send_response(302)
            self.send_header("Location", "/v1/other")
            self.end_headers()
        else:
            self.respond({"data": [{"id": "small"}, {"id": "large"}, {"id": "large"}]})

    def do_POST(self):
        self.check()
        n = int(self.headers["Content-Length"])
        assert 0 < n < 128 * 1024
        raw = self.rfile.read(n)
        if self.path == "/v1/audio/transcriptions":
            assert self.headers["Content-Type"].startswith("multipart/form-data;")
            assert b"RIFF" in raw and b"silence.wav" in raw and b"lab-file" in raw
            print("speech")
            for _ in range(250):
                if Path("mode").read_text() != "hold":
                    break
                time.sleep(0.02)
            self.respond({"text": "test input"})
            return
        assert self.path == "/v1/chat/completions"
        request = json.loads(raw)
        assert request["model"] == "lab-text"
        msgs = request["messages"]
        tool = None
        if request.get("tools"):
            assert [tool["function"]["name"] for tool in request["tools"]] == ["list_projects"]
            if len(msgs) == 1:
                assert "synthetic" in msgs[0]["content"].lower()
                tool = {
                    "id": "probe",
                    "type": "function",
                    "function": {"name": "list_projects", "arguments": "{}"},
                }
                print("probe")
                answer = ""
            else:
                assert msgs[-1]["role"] == "tool" and msgs[-1]["tool_call_id"] == "probe"
                assert json.loads(msgs[-1]["content"]) == dict(
                    items=[], total=0, synthetic_connection_test=True
                )
                print("complete")
                answer = "ready"
        else:
            assert b"test input" in raw
            print("cleanup")
            answer = "Test input."
        finish = "tool_calls" if tool else "stop"
        if request.get("stream"):
            delta = {"role": "assistant", "content": answer}
            if tool:
                delta["tool_calls"] = [dict(tool, index=0)]
            self.respond(
                [
                    {"choices": [{"index": 0, "delta": delta}]},
                    {
                        "choices": [{"index": 0, "delta": {}, "finish_reason": finish}],
                        "usage": {"prompt_tokens": 50, "completion_tokens": 9, "total_tokens": 59},
                    },
                ],
                True,
            )
        else:
            msg = {"role": "assistant", "content": answer}
            if tool:
                msg["tool_calls"] = [tool]
            self.respond({"choices": [{"message": msg, "finish_reason": finish}]})


def check_sni(sock, name, _ctx):
    sock.approved = name == "models.example.invalid"


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = check_sni
    http = HTTPServer(("0.0.0.0", 8443), Peer)
    http.socket = tls.wrap_socket(http.socket, server_side=True)
    print("ready")
    http.serve_forever()
