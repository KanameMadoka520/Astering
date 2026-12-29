"""Hold a committed rotation at the HTTPS boundary while the user presses Back."""

import argparse
from contextlib import contextmanager
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import threading
import time
from urllib.parse import urlparse

from browser_accounts import proxy
from browser_env import browser_env
from restore import ROOT, database, verify_lab, dump, restore
from traffic_http import candidate, sql


@contextmanager
def delay(work: Path, upstream: str):
    """No credentials in files, assertions or diagnostics. Only a refresh request can pass."""
    base = urlparse(upstream)
    assert base.hostname == "127.0.0.1" and base.port
    markers = work / "sync"
    markers.mkdir()
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if (
                self.path != "/api/v2/user/token/refresh"
                or self.headers.get("Content-Length", "0") != "0"
                or self.headers.get("Transfer-Encoding")
            ):
                return self.send_error(400)
            client = http.client.HTTPConnection(base.hostname, base.port, timeout=5)
            try:
                allowed = {
                    "cookie",
                    "host",
                    "user-agent",
                    "origin",
                    "sec-fetch-site",
                    "x-forwarded-proto",
                    "x-forwarded-for",
                    "referer",
                }
                headers = {k: v for k, v in self.headers.items() if k.lower() in allowed}
                client.request("POST", self.path, headers=headers)
                response = client.getresponse()
                data = response.read(8193)
                assert len(data) <= 8192
                seen.append(response.status)
                if (markers / "armed").exists():
                    (markers / "armed").unlink()
                    assert response.status == 200 and response.getheader("Set-Cookie")
                    (markers / "committed").touch()
                    until = time.monotonic() + 10
                    while not (markers / "release").exists() and time.monotonic() < until:
                        time.sleep(0.01)
                try:
                    self.send_response(response.status)
                    for key, value in response.getheaders():
                        if key.lower() in {
                            "set-cookie",
                            "cache-control",
                            "content-type",
                            "retry-after",
                        }:
                            self.send_header(key, value)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                except (ConnectionResetError, BrokenPipeError):
                    print("Client stopped awaiting response")
            finally:
                client.close()

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port, markers
        finally:
            (markers / "release").touch()
            server.shutdown()
            thread.join(timeout=3)
            print("Refresh response codes at origin", seen)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("engine", choices=["chromium", "firefox", "webkit"])
    parser.add_argument("--delay", type=int, default=190, choices=[0, 190, 420, 950])
    parser.add_argument("--switch", action="store_true")
    parser.add_argument("--no-locks", action="store_true")
    parser.add_argument("--avatar-race", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    assert web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(f.is_symlink() for f in web.rglob("*"))
    with TemporaryDirectory(dir=lab) as temp, database("a") as db:
        work = Path(temp)
        store = work / "files"
        store.mkdir()
        archive = work / "base"
        restore(db, archive, dump("reference", archive))
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        home = "https://127.0.0.1:" + str(port)
        with candidate(
            db,
            store,
            SERVICE_PUBLICURL=home + "/",
            WEB_ROOT=str(web),
            SERVICE_IPEXTRACTIONMETHOD="xff",
            SERVICE_TRUSTEDPROXIES="127.0.0.1/32",
        ) as base:
            with (
                delay(work, base) as (refresh_port, markers),
                proxy(work, port, base, refresh_port=refresh_port),
            ):
                params = dict(
                    home=home,
                    markers=str(markers),
                    delay=args.delay,
                    switchUser=args.switch,
                    noLocks=args.no_locks,
                    avatarRace=args.avatar_race,
                    password=os.environ["LAB_LOGIN"],
                )
                sp.run(
                    ["node", "tests/resume-back.mjs"],
                    cwd=ROOT / "web",
                    env=browser_env(lab, args.engine),
                    input=json.dumps(params),
                    text=True,
                    timeout=95,
                    check=True,
                )
        count = sql(db, "SELECT count(*) FROM sessions WHERE ip_address='192.0.2.27'")
        assert count == ("2" if args.switch else "1")
        print("PASS expected number of real logins after back and hard reload", count)


if __name__ == "__main__":
    main()
