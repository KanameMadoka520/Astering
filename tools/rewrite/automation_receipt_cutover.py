"""Rehearse a manually requested, disabled, no-model automation across a fenced cutover."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import socket
from tempfile import TemporaryDirectory

from archive_http import cli
from automation_receipt_navigation import make_plan, verify_rows
from bridge_assets import build, verify
from browser_cutover import HOME, serve
from browser_cutover_draft import digest, stage, verify_database_host
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from preview import preview_root
from restore import candidate_binary, database, old
from traffic_http import candidate, sql

WEB = Path(__file__).resolve().parents[2] / "web"
TEST = "tests/automation-run-cutover.mjs"


def login(api, user):
    return call(api, "/login", data={key: user[key] for key in ("username", "password")})["token"]


def check_history(api, db, users, plan, count, request_id, previous=None):
    owner, other = (login(api, user) for user in users)
    history = call(api, plan + "/runs", token=owner)
    assert history["total"] == count
    verify_rows(history["items"])
    if previous:
        assert previous in [row["id"] for row in history["items"]]
    else:
        previous = history["items"][0]["id"]
    call(api, plan + "/runs", 404, token=other)
    call(api, plan + "/run", 404, token=other, data={"request_id": request_id})
    for account in (owner, other):
        assert call(api, "/ai/conversations", token=account)["total"] == 0
    assert sql(db, "SELECT count(*) FROM notifications WHERE name = 'ai.automation'").strip() == "0"
    assert call(api, plan, token=owner)["enabled"] is False
    return previous


def main(args):
    verify_database_host()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = (lab / args.evidence).resolve()
    assert evidence.parent == lab and re.fullmatch(r"automation-run-cutover-[a-z0-9-]+", evidence.name)
    bundle = preview_root(args.bundle) if args.bundle else args.web_root.resolve(strict=True)
    assert bundle.is_relative_to(lab)
    binary = candidate_binary()
    assert re.fullmatch(r"(?:gate|opt)[0-9]+", binary.parent.name)
    assert binary.resolve(strict=True) == binary and os.access(binary, os.X_OK)
    for artifact in (bundle / ".vite/manifest.json", bundle / "index.html"):
        assert artifact.is_file()
    with socket.socket() as test:
        assert test.connect_ex(("127.0.0.1", int(HOME.rsplit(":", 1)[1]))) != 0
    evidence.mkdir()
    with socket.socket() as test:
        test.bind(("127.0.0.1", 0))
        port = test.getsockname()[1]
    result = {
        "profile": binary.parent.name,
        "app_sha256": digest(binary),
        "web_sha256": digest(bundle / ".vite/manifest.json"),
        "phase": args.expect,
        "bundle": bundle.name,
        "runner_sha256": digest(Path(__file__)),
        "browser_sha256": digest(WEB / TEST),
    }
    with TemporaryDirectory(prefix="manual-run-cutover-", dir=lab) as temp, database("a") as db:
        work = Path(temp)
        store, signals = work / "files", work / "signals"
        store.mkdir()
        signals.mkdir()
        # The legacy instance has no configured model or enabled plan to schedule;
        # it lives only on the already-verified internal Docker network.
        with old(db, store) as upstream:
            users = [dict(signup(), language="en") for _ in range(2)]
            for user in users:
                user["uid"] = call(upstream, "/register", 201, data=user)["id"]
            assets = build(work, bundle, upstream.removesuffix("/api"))
            assert verify(work) == set(assets)
        cli(db, store, "migrate", "up")
        options = dict(SERVICE_PUBLICURL=HOME + "/", WEB_ROOT=str(bundle), MAILER_ENABLED="false",
                       WEBHOOKS_ENABLED="false", JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0",
                       JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0")
        with ExitStack() as tasks:
            tasks.enter_context(serve(work, f"http://127.0.0.1:{port}/api"))
            executor = tasks.enter_context(ThreadPoolExecutor(max_workers=1))
            try:
                with candidate(db, store, **options) as upstream, serve(work, upstream + "/api", port):
                    plan = make_plan(upstream + "/api", login(upstream + "/api", users[0]), "Cutover run receipt")
                    browser = executor.submit(
                        browser_test, HOME, TEST, cwd=WEB, env=browser_env(lab, "chromium"),
                        isolated=True, timeout=100, payload=json.dumps(dict(base=HOME, users=users,
                            evidence=str(evidence), signals=str(signals), plan=plan,
                            experience=args.expect)),
                    )
                    stage(signals, browser, "candidate")
                    request_id = json.loads((evidence / "browser.json").read_text())["sent"][0]["request_id"]
                    original = check_history(upstream + "/api", db, users, plan, 1, request_id)
                cli(db, store, "migrate", "rollback-additions")
                with old(db, store) as upstream, serve(work, upstream, port):
                    stage(signals, browser, "legacy")
                    check_history(upstream, db, users, plan, 1, request_id, original)
                cli(db, store, "migrate", "up")
                with candidate(db, store, **options) as upstream, serve(work, upstream + "/api", port):
                    stage(signals, browser, "returned")
                    count = 2 if args.expect == "baseline" else 1
                    check_history(upstream + "/api", db, users, plan, count, request_id, original)
                assert browser.result(timeout=12) == 0
                result.update(first_receipt_preserved=True, final_runs=count, scheduled_runs=0,
                              conversations=0, notifications=0, nonowner_read=404, nonowner_replay=404)
            finally:
                (signals / "stop").touch()
    (evidence / "server.json").write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    web = parser.add_mutually_exclusive_group(required=True)
    web.add_argument("--bundle", help="Name of the frozen bundle in the lab")
    web.add_argument("--web-root", type=Path, help="Local Vite bundle inside ASTERING_LAB_DIR")
    parser.add_argument("--evidence", required=True)
    parser.add_argument("--expect", choices=("baseline", "fixed"), required=True)
    main(parser.parse_args())
