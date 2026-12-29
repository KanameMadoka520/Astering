"""Run doctor storage probes against loopback and an optional disposable MinIO."""
import argparse
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Thread
import time
from urllib.parse import parse_qs, urlsplit

from objects_http import BUCKET, admin, ephemeral
from restore import database, dump, manifest, restore, verify_lab


PREFIX = f"/{BUCKET}/files/"
TAG = '"probe-fixture"'
VERSION = "fixture-version+/="
WRITE = "--probe-storage-write"
SERVICES = "--probe-services"


@contextmanager
def endpoint():
    state = {}

    class S3(BaseHTTPRequestHandler):
        def reply(self, status, payload=b"", *, tagged=False, versioned=False, size=None):
            self.send_response(status)
            self.send_header("Content-Length", str(len(payload) if size is None else size))
            if tagged:
                self.send_header("ETag", TAG)
            if versioned:
                self.send_header("x-amz-version-id", VERSION)
            self.end_headers()
            if payload:
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    # The client closes a request when its phase times out.
                    pass

        def handle_request(self):
            route = urlsplit(self.path)
            assert self.headers["Authorization"].startswith("AWS4-HMAC-SHA256 ")
            assert route.path.startswith(PREFIX)
            key = route.path.removeprefix(PREFIX)
            state["requests"].append((self.command, key, parse_qs(route.query)))
            if self.command == "HEAD":
                assert key == "1" and not route.query
                self.reply(200, tagged=True, size=len(b"preserve this original"))
                return
            case = state["case"]
            versioned = case in ("versioned", "delete-denied")
            assert re.fullmatch(r"\.astering-doctor-[0-9a-f-]{36}", key), key
            if self.command == "PUT":
                assert not route.query and self.headers.get("If-None-Match") == "*"
                bytes_ = self.rfile.read(int(self.headers["Content-Length"]))
                assert len(bytes_) == 16
                if case in ("write-denied", "occupied"):
                    self.reply(403 if case == "write-denied" else 412)
                    return
                assert state["bytes"] is None
                state["bytes"] = bytes_
                if case == "write-timeout":
                    time.sleep(8.35)
                if case == "unknown-write":
                    self.reply(503)
                else:
                    self.reply(200, tagged=True, versioned=versioned)
                return
            expected_query = {"versionId": [VERSION]} if versioned else {}
            assert parse_qs(route.query) == expected_query
            assert state["bytes"] is not None
            if self.command == "GET":
                expected_tag = None if case in ("write-timeout", "unknown-write") else TAG
                assert self.headers.get("If-Match") == expected_tag
                if case == "read-timeout":
                    payload = state["bytes"]
                    time.sleep(8.35)
                    self.reply(200, payload, tagged=True)
                elif case == "read-denied":
                    self.reply(403)
                else:
                    payload = b"wrong nonce data" if case == "unknown-write" else state["bytes"]
                    self.reply(200, payload, tagged=True, versioned=versioned)
                return
            assert self.command == "DELETE" and self.headers.get("If-Match") == TAG
            if case == "delete-denied":
                self.reply(403)
            elif case == "delete-timeout":
                time.sleep(8.35)
                self.reply(503)
            else:
                state["bytes"] = None
                self.reply(204)

        do_HEAD = do_PUT = do_GET = do_DELETE = handle_request

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), S3) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            settings = {
                "ENDPOINT": f"http://127.0.0.1:{server.server_port}",
                "ACCESSKEY": "private-doctor-test-user",
                "SECRETKEY": "private-doctor-test-key",
                "BUCKET": BUCKET,
                "USEPATHSTYLE": "true",
            }
            yield {"ASTERING_FILES_S3_" + key: value for key, value in settings.items()}, state
        finally:
            server.shutdown()
            thread.join(timeout=3)


def scenarios(root, db):
    with endpoint() as (options, state):
        def check(case, flags, methods, *, failure=None, left=False):
            state.update(case=case, requests=[], bytes=None)
            output = admin(root, db, options, "doctor", *flags, fail=failure is not None)
            assert [method for method, _, _ in state["requests"]] == methods, state["requests"]
            keys = {key for method, key, _ in state["requests"] if method != "HEAD"}
            assert len(keys) <= 1
            if failure:
                assert all(message in output for message in failure), output
                assert not keys or f"key_suffix={next(iter(keys))}" in output
            assert (state["bytes"] is not None) == left
            return output

        assert "network not probed" in check("unused", [], [])
        assert "S3 HEAD completed" in check("unused", [SERVICES], ["HEAD"])
        admin(root, db, options, "doctor", WRITE, WRITE, fail=True)
        assert "readback and cleanup completed" in check("normal", [WRITE], ["PUT", "GET", "DELETE"])
        check("versioned", [WRITE, SERVICES], ["PUT", "GET", "DELETE"])
        check("write-denied", [WRITE], ["PUT"], failure=["PUT rejected (HTTP 403)", "cleanup=not_created"])
        check("occupied", [WRITE], ["PUT"], failure=["PUT rejected (HTTP 412)", "cleanup=not_created"])
        check("read-denied", [WRITE], ["PUT", "GET", "DELETE"], failure=["GET returned HTTP 403", "cleanup=removed"])
        check("delete-denied", [WRITE], ["PUT", "GET", "DELETE"], left=True,
              failure=["DELETE returned HTTP 403", "version_id_urlencoded=fixture-version%2B%2F%3D", "cleanup=unconfirmed"])
        check("unknown-write", [WRITE], ["PUT", "GET"], left=True,
              failure=["PUT returned HTTP 503", "GET readback bytes did not match", "cleanup=unconfirmed"])
        check("write-timeout", [WRITE], ["PUT", "GET", "DELETE"], failure=["PUT timed out", "cleanup=removed"])
        check("read-timeout", [WRITE], ["PUT", "GET", "DELETE"], failure=["GET timed out", "cleanup=removed"])
        check("delete-timeout", [WRITE], ["PUT", "GET", "DELETE"], left=True,
              failure=["DELETE timed out", "cleanup=unconfirmed"])
        print("PASS loopback requests, exclusive creation, version-specific cleanup, denials, phase timeouts and safe unmatched nonce")


def object_storage(root, db):
    with ephemeral() as (options, mc):
        original = b"leave this numeric original intact"
        mc("pipe", "/tmp/sentinel", body=original)
        mc("cp", "--quiet", "--disable-multipart", "/tmp/sentinel", f"lab/{BUCKET}/files/1")
        for versioned in (False, True):
            if versioned:
                mc("version", "enable", "lab/" + BUCKET)
            listing = ("ls", "--versions", "--recursive", "--json", "lab/" + BUCKET)
            before = mc(*listing).stdout
            assert b"files/1" in before, before
            assert "readback and cleanup completed" in admin(root, db, options, "doctor", WRITE)
            assert mc(*listing).stdout == before
            assert mc("cat", f"lab/{BUCKET}/files/1").stdout == original
        wrong = {**options, "ASTERING_FILES_S3_SECRETKEY": "untrusted-doctor-credential"}
        assert "PUT rejected (HTTP 403)" in admin(root, db, wrong, "doctor", WRITE, fail=True)
        assert mc(*listing).stdout == before
        print("PASS signed MinIO requests, original retained, no canary versions or delete markers, denied credential")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--minio", action="store_true", help="also run against a cached, disposable MinIO image")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory(prefix="astering3-doctor-") as temporary:
        root = Path(temporary)
        source = root / "baseline.pgdump"
        restore(db, source, dump("reference", source))
        files = root / "files"
        files.mkdir()
        before = manifest(db, files)
        scenarios(root, db)
        if args.minio:
            object_storage(root, db)
        assert manifest(db, files) == before
        print("PASS database, file tree and originals unchanged")


if __name__ == "__main__":
    main()
