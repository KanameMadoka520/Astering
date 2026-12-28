"""Only serves the small, synthetic Planka files in this lab container."""

from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json
import ssl
import time

KEY = Path("token").read_text()
BASE = "/archive/api/"
LOGOUT = BASE + "access-tokens/me"


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, code, payload=b"", name="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", name)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if payload:
            self.wfile.write(payload)

    def verify(self):
        assert self.headers["Host"] == "planka.example.invalid:8443"
        assert self.connection.approved
        mode = Path("mode").read_text()
        if mode == "password":
            if self.path.startswith("/archive/attachments/"):
                assert self.headers["Cookie"] == "accessToken=" + KEY
            else:
                assert self.headers["Authorization"] == "Bearer " + KEY
        else:
            assert self.headers["X-API-Key"] == KEY
        return mode

    def do_POST(self):
        assert self.connection.approved and self.path == BASE + "access-tokens"
        assert "Authorization" not in self.headers and "Cookie" not in self.headers
        size = int(self.headers["Content-Length"])
        assert 0 < size < 2048
        data = json.loads(self.rfile.read(size))
        assert data == {"emailOrUsername": "fixture", "password": KEY}
        print("login")
        self.send(200, json.dumps({"item": KEY}).encode())

    def do_DELETE(self):
        assert self.verify() == "password" and self.path == LOGOUT
        print("logout")
        self.send(204)

    def do_GET(self):
        mode = self.verify()
        if self.path == BASE + "users/me":
            print("identity")
            if mode == "redirect":
                self.send_response(302)
                self.send_header("Location", "/archive/api/projects")
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                self.send(200, b'{"item":{"id":"1"}}')
            return
        if self.path == BASE + "projects":
            print("projects")
            for _ in range(300):
                if Path("mode").read_text() != "hold":
                    break
                time.sleep(0.025)
            self.send(200, Path("projects").read_bytes())
            return
        for board in ["10", "11", "20"]:
            if self.path == BASE + "boards/" + board:
                print("board" + board)
                self.send(200, Path("board" + board).read_bytes())
                return
        for part, key in [("cards/2000/comments", "comments"), ("lists/1003/cards", "archived")]:
            if self.path == BASE + part:
                print(key)
                self.send(200, Path(key).read_bytes())
                return
            if self.path.startswith(BASE + part + "?"):
                assert "beforeId=6000" in self.path if key == "comments" else "2100" in self.path
                print(key + "-end")
                self.send(200, b'{"items":[]}')
                return
        if self.path == "/archive/attachments/3000/download/cover.png":
            print("cover")
            self.send(200, Path("cover").read_bytes(), "image/png")
            return
        if self.path == "/archive/attachments/3001/download/broken.txt":
            print("missing")
            self.send(404)
            return
        print("unexpected")
        self.send(404)


def check_sni(sock, name, _ctx):
    sock.approved = name == "planka.example.invalid"


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = check_sni
    http = HTTPServer(("0.0.0.0", 8443), Peer)
    http.socket = tls.wrap_socket(http.socket, server_side=True)
    print("ready")
    http.serve_forever()
