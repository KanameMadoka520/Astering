"""Serve the synthetic MiMo JSON and SSE contract inside the private TLS peer."""

import base64
from http.server import ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import runpy
import ssl
import time
import wave


common = runpy.run_path("common")
MODE = Path("mode")


class MimoPeer(common["Peer"]):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        self.check()
        assert self.path == "/v1/chat/completions"
        assert self.headers.get_content_type() == "application/json"
        size = int(self.headers["Content-Length"])
        assert 0 < size < 12 * 1024
        body = json.loads(self.rfile.read(size))
        assert body["model"] == "mimo-v2.5-asr" and body["asr_options"] == {"language": "zh"}
        mode = MODE.read_text()
        expected = {"normal": True, "interrupted": True, "json": False, "shared": False}[mode]
        assert body["stream"] is expected
        message, = body["messages"]
        part, = message["content"]
        assert message["role"] == "user" and part["type"] == "input_audio"
        audio = part["input_audio"]
        assert audio["format"] == "wav" and audio["data"].startswith("data:audio/wav;base64,")
        recording = base64.b64decode(audio["data"].split(",", 1)[1], validate=True)
        with wave.open(BytesIO(recording)) as source:
            assert (source.getnchannels(), source.getsampwidth(), source.getframerate()) == (1, 2, 16000)
            assert source.getnframes() == 1600 and source.readframes(1600) == bytes(3200)
        print(f"{mode} stream={str(expected).lower()}", flush=True)
        if not expected:
            self.respond({"choices": [{"message": {"content": "MiMo fixture transcript."}}]})
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        if mode == "interrupted":
            data = b'data: {"choices":[{"delta":{"content":"Unconfirmed fixture transcript"}}]}\n\n'
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self.send_header("Connection", "close")
        self.end_headers()
        self.send_event({"choices": [{"delta": {"content": "MiMo fixture "}}]})
        self.send_event({"choices": [{"delta": {"content": "transcript."}}]})
        self.send_event({"choices": [], "usage": {"completion_tokens": 3}})
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()
        # The harness changes the mode after the API returns. A client that
        # waits for EOF exceeds the harness's shorter HTTP timeout.
        until = time.monotonic() + 15
        while MODE.read_text() == mode and time.monotonic() < until:
            time.sleep(0.02)

    def send_event(self, frame):
        self.wfile.write(b"data: " + json.dumps(frame).encode() + b"\n\n")
        self.wfile.flush()


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), MimoPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
