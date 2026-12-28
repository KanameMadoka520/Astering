"""Only serves local lab requests. No DNS, proxy, vendor connection or real account."""

from base64 import urlsafe_b64encode
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Thread
from urllib.parse import parse_qs, urlsplit


def photo():
    return {
        "id": "PX_1",
        "urls": {"raw": "https://images.unsplash.com/photo-12345?ixid=provider&foo=ignored"},
        "links": {
            "download_location": "https://api.unsplash.com/photos/PX_1/download?ixid=provider"
        },
        "blur_hash": "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
        "user": {"username": "astro", "name": "天文台"},
    }


class Peer:
    def __init__(self, jpeg):
        self.events = []
        self.errors = []
        self.mode = "ready"
        self.challenge = {}
        self.jpeg = jpeg

    def serve(self, method, raw, headers, body):
        url = urlsplit(raw)
        host, _, path = url.path.lstrip("/").partition("/")
        assert not url.scheme and not url.netloc and not url.fragment
        assert "synthetic-only" not in raw and "lab-code" not in raw
        assert not headers.get("cookie")
        auth = headers.get("authorization")
        query = parse_qs(url.query)
        self.events.append((method, host, path))
        if host == "api.unsplash.com":
            assert auth == "Client-ID synthetic-only" and method == "GET"
            if path == "topics/wallpapers/photos":
                assert query["order_by"] == ["latest"]
                return 200, [photo()]
            if path == "search/photos":
                assert query["per_page"] == ["25"]
                if self.mode == "busy":
                    return 429, {}
                return 200, {"results": [photo()], "total_pages": 2}
            if path == "photos/PX_1":
                return 200, photo()
            if path == "photos/missing":
                return 404, {}
            if path == "photos/PX_1/download":
                assert query == {"ixid": ["provider"]}
                if self.mode == "reject":
                    return 503, {}
                return 200, {}
            raise AssertionError
        if host == "images.unsplash.com":
            assert not auth and method == "GET" and path == "photo-12345"
            assert query["fm"] == ["jpg"] and query["ixid"] == ["provider"] and "foo" not in query
            if self.mode == "corrupt":
                return 200, b"invalid"
            if self.mode == "redirect":
                return 307, b""
            return 200, self.jpeg
        if host == "views.unsplash.com":
            assert not auth and method == "GET" and path == "v"
            return 200, {}
        if (host, path) in {
            ("login.microsoftonline.com", "common/oauth2/v2.0/token"),
            ("api.todoist.com", "oauth/access_token"),
        }:
            assert method == "POST" and not auth
            form = parse_qs(body.decode())
            assert form["client_secret"] == ["synthetic-only"]
            assert form["grant_type"] == ["authorization_code"]
            assert form["code"] == ["lab-code"]
            assert form["client_id"] == ["lab-client"]
            provider = "microsoft-todo" if host == "login.microsoftonline.com" else "todoist"
            verifier = form["code_verifier"][0]
            assert form["redirect_uri"][0].endswith("/migrate/" + provider)
            assert (
                urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("=")
                == self.challenge[provider]
            )
            return 200, {"access_token": "lab-access-" + provider, "token_type": "Bearer"}
        if host == "api.trello.com":
            assert (
                method == "GET"
                and auth == 'OAuth oauth_consumer_key="synthetic-only", oauth_token="lab-code"'
            )
            return 200, {
                "1/members/me": {"id": "m1"},
                "1/members/me/boards": [{"id": "b1", "name": "研磨排期"}],
                "1/boards/b1/lists": [
                    {"id": "l2", "name": "在途", "pos": 20},
                    {"id": "l1", "name": "组装", "pos": 10},
                ],
                "1/boards/b1/checklists": [],
                "1/boards/b1/actions": [],
                "1/boards/b1/cards/open": [
                    {
                        "id": "a1",
                        "name": "运送镜片",
                        "desc": "仅 **本人** 领取",
                        "pos": 10,
                        "idList": "l2",
                        "labels": [],
                        "attachments": [],
                    }
                ],
            }[path]
        if host == "graph.microsoft.com":
            assert method == "GET" and auth == "Bearer lab-access-microsoft-todo"
            assert headers.get("prefer") == 'outlook.timezone="UTC"'
            if path == "v1.0/me/todo/lists":
                return 200, {"value": [{"id": "L1", "displayName": "站点复核"}]}
            assert path == "v1.0/me/todo/lists/L1/tasks"
            if query:
                assert query == {"$skiptoken": ["second"]}
                return 200, {
                    "value": [
                        {"id": "ms-1", "title": "重复记录"},
                        {"id": "ms-2", "title": "封存备件", "status": "completed"},
                    ]
                }
            link = "https://graph.microsoft.com/v1.0/me/todo/lists/L1/tasks?$skiptoken=second"
            if self.mode == "invalid-page":
                link = "https://example.invalid/rejected"
            return 200, {"value": [{"id": "ms-1", "title": "标定仪器"}], "@odata.nextLink": link}
        assert host == "api.todoist.com" and auth == "Bearer lab-access-todoist"
        if path == "api/v1/sync":
            assert method == "POST" and parse_qs(body.decode())["sync_token"] == ["*"]
            return 200, {
                "projects": [{"id": "p1", "name": "成像现场"}],
                "sections": [{"id": "s1", "project_id": "p1", "name": "校准"}],
                "items": [
                    {"id": "v1", "project_id": "p1", "section_id": "s1", "content": "核对色温"}
                ],
            }
        assert method == "GET"
        return 200, {
            "api/v1/projects/archived": {"results": []},
            "api/v1/tasks/completed": {"items": []},
        }[path]


@contextmanager
def serve(jpeg):
    peer = Peer(jpeg)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def handle_request(self):
            try:
                size = int(self.headers.get("content-length", 0))
                assert 0 <= size <= 16384
                body = self.rfile.read(size)
                code, value = peer.serve(self.command, self.path, self.headers, body)
            except Exception as error:
                peer.errors.append((type(error).__name__, len(peer.events)))
                code, value = 500, {}
            self.send_response(code)
            if code == 307:
                self.send_header("Location", "/external-denied")
            if isinstance(value, bytes):
                data = value
                self.send_header("Content-Type", "image/jpeg")
            else:
                data = json.dumps(value, ensure_ascii=False).encode()
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = handle_request

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, args=(0.1,), daemon=True)
        thread.start()
        try:
            yield peer, server.server_address[1]
        finally:
            server.shutdown()
            thread.join(3)
            assert not thread.is_alive() and not peer.errors, peer.errors
