"""Measure the four assistant entry points on one private frozen application."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import file_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Thread

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate


BACKEND_SHA = "01410da3a2cb118fcd0e6710c2838157a84daba414c1825b4f392f07e693ddae"
MANIFEST_SHA = "b4393b5d5daff607b2f031bd04bc2e8538bae73f6444b4221748e7da3513b0f5"
NOTE = "导航验收 · 望远镜校准"
CHAT = "导航验收 · 月面观测"


class DenyProxy(BaseHTTPRequestHandler):
    def deny(self):
        self.server.denied[self.command] = self.server.denied.get(self.command, 0) + 1
        self.send_error(403)

    do_CONNECT = do_DELETE = do_GET = do_HEAD = do_OPTIONS = do_PATCH = do_POST = do_PUT = deny

    def log_message(self, *_):
        pass


@contextmanager
def deny_proxy():
    with ThreadingHTTPServer(("127.0.0.1", 0), DenyProxy) as server:
        server.denied = {}
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()


def sha256(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def record(evidence, label):
    line = f"{datetime.now(timezone.utc).isoformat()} {label}"
    with (evidence / "phases.log").open("a") as log:
        print(line, file=log)
    print(line, flush=True)


def prepare(api):
    person = signup()
    credentials = {field: person[field] for field in ("username", "password")}
    call(api, "/register", 201, data=person)
    token = call(api, "/login", data=credentials)["token"]
    call(api, "/notes", 201, token=token, data=dict(title=NOTE, content="镜片清洁和校准记录。"))
    call(api, "/ai/conversations", 201, token=token, data=dict(title=CHAT))
    return credentials, token


def verify_no_runs(files, api, token):
    listing = call(api, "/ai/automations", token=token)
    assert listing["total"] == 0 and not listing["items"]
    ledgers = sum(1 for _ in files.rglob(".automations.enc"))
    assert ledgers == 0
    return dict(plans=0, ledgers=ledgers)


def journey(lab, web, evidence, rounds):
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0",
                    JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0")
    with TemporaryDirectory(prefix="a3-assistant-nav-") as temp, database("c") as db:
        files = Path(temp, "files")
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with candidate(db, files, **settings, **same_origin()) as origin, deny_proxy() as proxy:
            api = origin + "/api"
            credentials, token = prepare(api)
            before = verify_no_runs(files, api, token)
            record(evidence, "browser-start")
            status = browser_test(
                origin, "tests/assistant-navigation-perf.mjs", cwd=ROOT / "web",
                env=browser_env(lab, "chromium"), isolated=False, timeout=220,
                payload=json.dumps(dict(origin=origin, proxyPort=proxy.server_port, credentials=credentials,
                                        evidence=str(evidence), note=NOTE, chat=CHAT, rounds=rounds)),
            )
            after = verify_no_runs(files, api, token)
            record(evidence, f"browser-exit-{status}")
            (evidence / "read-only.json").write_text(json.dumps(dict(before=before, after=after, denied=proxy.denied), indent=2) + "\n")
            return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("--smoke", action="store_true", help="only two measured cycles per viewport")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    assert re.fullmatch(r"assistive-perf-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    binary = candidate_binary().resolve(strict=True)
    web = (lab / "board/bundles/pw298m").resolve(strict=True)
    assert binary.parent.name == "opt297" and web.name == "pw298m" and web.is_relative_to(lab)
    assert sha256(binary) == BACKEND_SHA and sha256(web / ".vite/manifest.json") == MANIFEST_SHA
    evidence = lab / args.evidence
    evidence.mkdir()
    (evidence / "build.json").write_text(json.dumps(dict(profile="opt297", bundle="pw298m", backend_sha256=BACKEND_SHA,
                                                        manifest_sha256=MANIFEST_SHA, smoke=args.smoke), indent=2) + "\n")
    status = 1
    try:
        record(evidence, "fixture-start")
        status = journey(lab, web, evidence, 2 if args.smoke else 20)
        record(evidence, "fixture-cleanup-complete")
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
        record(evidence, f"finished-{status}")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
