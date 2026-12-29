"""Verify unsent chat text during a real .81 → 3.0 → .81 switch."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import socket
from tempfile import TemporaryDirectory
import time

from bridge_assets import build, verify
from browser_cutover import HOME, serve
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from preview import preview_root
from restore import ROOT, candidate_binary, compose, database, lab as identity_lab, old, out
from traffic_http import candidate


def digest(path):
    with path.open("rb") as file:
        return file_digest(file, "sha256").hexdigest()


def verify_database_host():
    service = out(*compose, "ps", "-q", "db")
    assert service and identity_lab["address"](service) == os.environ["LAB_PG"]
    assert out("docker", "inspect", "-f",
               '{{index .Config.Labels "com.docker.compose.project"}}', service) == "astering3-lab"
    assert out("docker", "network", "inspect", "-f",
               "{{.Internal}}", identity_lab["NETWORK"]) == "true"


def fixture(base):
    users = [dict(signup(), language="en") for _ in range(2)]
    for user in users:
        user["uid"] = call(base, "/register", 201, data=user)["id"]
    owner = call(base, "/login", data={key: users[0][key] for key in ("username", "password")})["token"]
    status, chat = call(base, "/ai/conversations", None, token=owner,
                        data={"title": "Synthetic cutover conversation"})
    assert status in (200, 201)
    assert re.fullmatch(r"[a-f0-9-]{36}", chat["id"])
    return users, owner, chat["id"]


def check_empty(base, token, chat):
    record = call(base, "/ai/conversations/" + chat, token=token)
    assert record["id"] == chat and not record.get("turns") and not record.get("draft_attachments")


def stage(folder, browser, name):
    (folder / (name + ".start")).touch(exist_ok=False)
    deadline = time.monotonic() + 38
    while not (folder / (name + ".done")).is_file():
        if browser.done():
            raise RuntimeError(f"browser exited {browser.result()} before {name}")
        if time.monotonic() >= deadline:
            raise TimeoutError(name)
        time.sleep(0.05)
    print("PASS", name, flush=True)


def main(args):
    os.umask(0o077)
    verify_database_host()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"cutover-draft-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    web = preview_root(args.bundle)
    binary = candidate_binary()
    assert re.fullmatch(r"(?:gate|opt)[0-9]+", binary.parent.name)
    assert binary.resolve(strict=True) == binary and os.access(binary, os.X_OK)
    assert (web / "sw.js").is_file()
    evidence = lab / args.evidence
    evidence.mkdir()
    (evidence / "build.json").write_text(json.dumps({
        "profile": binary.parent.name, "binary_sha256": digest(binary),
        "bundle": web.name, "manifest_sha256": digest(web / ".vite/manifest.json"),
        "worker_sha256": digest(web / "sw.js"), "worker": args.worker,
        "early_candidate": args.early_candidate, "rollback": args.rollback,
        "runner_sha256": digest(Path(__file__)),
        "browser_sha256": digest(ROOT / "web/tests/cutover-draft.mjs"),
    }, indent=2) + "\n")
    with socket.socket() as test:
        test.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        test.bind(("127.0.0.1", 13456))
    with socket.socket() as test:
        test.bind(("127.0.0.1", 0))
        upstream_port = test.getsockname()[1]
    with TemporaryDirectory(prefix="cutover-draft-", dir=lab) as temp, database("a") as db:
        work = Path(temp)
        store, signals = work / "files", work / "signals"
        store.mkdir()
        signals.mkdir()
        options = dict(
            SERVICE_PUBLICURL=HOME + "/", WEB_ROOT=str(web), MAILER_ENABLED="false",
            WEBHOOKS_ENABLED="false", JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0",
            JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0",
        )
        with ExitStack() as tasks:
            try:
                with old(db, store) as upstream:
                    users, owner, chat = fixture(upstream)
                    check_empty(upstream, owner, chat)
                    assets = build(work, web, upstream.removesuffix("/api"))
                    assert verify(work) == set(assets)
                    tasks.enter_context(serve(work, f"http://127.0.0.1:{upstream_port}/api"))
                    executor = tasks.enter_context(ThreadPoolExecutor(max_workers=1))
                    browser = executor.submit(
                        browser_test, HOME, "tests/cutover-draft.mjs", cwd=ROOT / "web",
                        env=browser_env(lab, "chromium"), isolated=True, timeout=130,
                        payload=json.dumps(dict(base=HOME, users=users, chat=chat, signals=str(signals),
                                                evidence=str(evidence), worker=args.worker,
                                                earlyCandidate=args.early_candidate, rollback=args.rollback)),
                    )
                    with serve(work, upstream, upstream_port):
                        stage(signals, browser, "open-81")
                stage(signals, browser, "maintenance-1")
                with candidate(db, store, **options) as upstream, serve(work, upstream + "/api", upstream_port):
                    stage(signals, browser, "move-3")
                    check_empty(upstream + "/api", owner, chat)
                stage(signals, browser, "maintenance-2")
                with old(db, store) as upstream, serve(work, upstream, upstream_port):
                    stage(signals, browser, "back-81")
                    check_empty(upstream, owner, chat)
                status = browser.result(timeout=12)
                assert status == 0, f"browser returned {status}"
            finally:
                (signals / "stop").touch()
    print("PASS no conversation turns were committed; database and file root removed", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--evidence", required=True)
    parser.add_argument("--worker", choices=("allow", "block"), default="allow")
    parser.add_argument("--early-candidate", action="store_true", help="Open a fresh 3.0 tab before activating its worker")
    parser.add_argument("--rollback", choices=("fresh", "original"), default="fresh",
                        help="Reload a new 3.0 tab or the original .81 tab upgraded to 3.0")
    main(parser.parse_args())
