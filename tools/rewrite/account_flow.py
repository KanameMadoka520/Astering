"""Exercise personal settings and recovery in temporary databases and browsers."""

import argparse
from contextlib import contextmanager, nullcontext
from http.server import BaseHTTPRequestHandler, HTTPServer
from ipaddress import ip_address
import json
import os
from pathlib import Path
from queue import Empty
import re
import signal
import subprocess
import tempfile
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from compass_flow import loopback
from notebook import candidate_binary
from preview import preview_root
from recovery_contract import mail, old_server, relay, unpack
from restore import ROOT, database, dump, lab, old, restore, verify_lab
from traffic_http import config


@contextmanager
def mailbox(smtp):
    fragments = ("userEmailConfirm", "userPasswordReset", "accountDeletionConfirm")
    link = re.compile(r"#(" + "|".join(fragments) + r")=([A-Za-z0-9_-]+)")

    class Mail(BaseHTTPRequestHandler):
        def log_message(self, _format, *_args):
            pass

        def do_GET(self):
            query = parse_qs(urlsplit(self.path).query)
            address = query.get("to", [""])[0]
            kind = query.get("purpose", [""])[0]
            if not re.fullmatch(r"[a-z0-9._+-]+@example\.test", address) or kind not in (*fragments, "notice"):
                self.send_error(400)
                return
            while True:
                try:
                    message = smtp.messages.get_nowait()
                except Empty:
                    break
                recipient, body = unpack(message)
                found = link.findall(body)
                assert len(found) <= 1
                purpose, token = found[0] if found else ("notice", None)
                pending.append((recipient, purpose, token))
            for index, (recipient, purpose, token) in enumerate(pending):
                if (recipient, purpose) == (address, kind):
                    pending.pop(index)
                    payload = json.dumps({"token": token}).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return
            self.send_error(404)

    pending = []
    with HTTPServer(("127.0.0.1", 0), Mail) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield "http://127.0.0.1:" + str(server.server_address[1])
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def previous(db, files, uses_mail):
    if uses_mail:
        with old_server(db) as (service, smtp):
            with browser_origin(service) as origin:
                yield origin, smtp
    else:
        with old(db, files) as service, browser_origin(service) as origin:
            yield origin, None


@contextmanager
def browser_origin(service):
    address = urlsplit(service)
    assert address.scheme == "http" and ip_address(address.hostname).is_private and address.port
    with loopback(address) as origin:
        yield origin


@contextmanager
def candidate(db, files, web, uses_mail):
    with (relay() if uses_mail else nullcontext()) as smtp:
        flags = dict(JOBS_MAIL="1", MAILER_QUEUELENGTH="100", **mail(smtp.server_address[1])) if smtp else {}
        env = config(db, files, WEB_ROOT=str(web), **flags)
        origin = "http://" + env["ASTERING_SERVICE_INTERFACE"]
        env["ASTERING_SERVICE_PUBLICURL"] = origin + "/"
        with subprocess.Popen([candidate_binary()], env=env, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL) as service:
            try:
                lab["wait_for_service"](origin + "/api")
                if service.poll() is not None:
                    raise RuntimeError("Rust refused the synthetic account settings configuration")
                yield origin, smtp
            finally:
                service.terminate()
                service.wait(timeout=12)


def run_version(version, args, evidence, worklogs):
    whitelist = (
        "PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM",
    )
    env = {key: os.environ[key] for key in whitelist if key in os.environ}
    if args.engine == "webkit" and (worklogs / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(worklogs / "wk-browser")
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
    uses_mail = args.suite in ("email", "recovery")
    with database("b") as db, tempfile.TemporaryDirectory() as work:
        path = Path(work)
        archive = path / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = path / "files"
        files.mkdir()
        service = previous(db, files, uses_mail) if version == "legacy" else candidate(
            db, files, preview_root(args.bundle), uses_mail,
        )
        with service as (origin, smtp), (mailbox(smtp) if smtp else nullcontext("")) as inbox:
            output = evidence / version
            output.mkdir()
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, ENGINE=args.engine, ACCOUNT_VERSION=version,
                       ACCOUNT_EVIDENCE=str(output), SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
                       ACCOUNT_SUITE=args.suite, ACCOUNT_TEST_MAILBOX=inbox)
            return subprocess.run(["node", "tests/account-flow.mjs"], cwd=ROOT / "web", env=env,
                                  timeout=420).returncode


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument(
        "suite", choices=("avatar", "avatar-modes", "general", "general-retry", "privacy", "password",
                          "factor", "email", "recovery", "bark-form"),
    )
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"account-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    worklogs = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = worklogs / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    raise SystemExit(any([run_version(version, args, evidence, worklogs) for version in versions]))
