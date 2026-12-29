"""Read the same long conversation in one live browser across 3.0, .81 and 3.0."""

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
from arona_history_window import fill
from bridge_assets import build, verify
from browser_cutover import HOME, serve
from browser_cutover_draft import digest, stage, verify_database_host
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from preview import preview_root
from restore import candidate_binary, database, old
from traffic_http import candidate

WEB = Path(__file__).resolve().parents[2] / "web"
TEST = "tests/cutover-history.mjs"
OPTIONS = dict(
    SERVICE_PUBLICURL=HOME + "/", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
    JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0", JOBS_MAIL="0",
    JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0",
)


def main(args):
    verify_database_host()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    binary = candidate_binary()
    assert binary.resolve(strict=True) == binary and os.access(binary, os.X_OK)
    assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
    assert re.fullmatch(r"cutover-history-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    assert args.width in (390, 1366)
    with socket.socket() as test:
        assert test.connect_ex(("127.0.0.1", int(HOME.rsplit(":", 1)[1]))) != 0
    with socket.socket() as test:
        test.bind(("127.0.0.1", 0))
        port = test.getsockname()[1]
    evidence = lab / args.evidence
    evidence.mkdir()
    (evidence / "build.json").write_text(json.dumps({
        "binary_sha256": digest(binary), "profile": binary.parent.name,
        "manifest_sha256": digest(web / ".vite/manifest.json"), "bundle": web.name,
        "width": args.width, "runner_sha256": digest(Path(__file__)),
        "browser_sha256": digest(WEB / TEST),
    }, indent=2) + "\n")

    with TemporaryDirectory(prefix="cutover-history-", dir=lab) as temp, database("a") as db:
        work = Path(temp)
        store, signals = work / "files", work / "signals"
        store.mkdir()
        signals.mkdir()
        with old(db, store) as upstream:
            users = [dict(signup(), language="en") for _ in range(2)]
            for user in users:
                user["uid"] = call(upstream, "/register", 201, data=user)["id"]
            assets = build(work, web, upstream.removesuffix("/api"))
            assert verify(work) == set(assets)
        fill(store, users[0]["uid"])
        cli(db, store, "migrate", "up")
        with ExitStack() as tasks:
            tasks.enter_context(serve(work, f"http://127.0.0.1:{port}/api"))
            executor = tasks.enter_context(ThreadPoolExecutor(max_workers=1))
            try:
                with candidate(db, store, WEB_ROOT=str(web), **OPTIONS) as upstream:
                    with serve(work, upstream + "/api", port):
                        browser = executor.submit(
                            browser_test, HOME, TEST, cwd=WEB, env=browser_env(lab, "chromium"),
                            isolated=True, timeout=100, payload=json.dumps(dict(base=HOME, users=users,
                                width=args.width, evidence=str(evidence), signals=str(signals))),
                        )
                        stage(signals, browser, "window-rust")
                cli(db, store, "migrate", "rollback-additions")
                with old(db, store) as upstream, serve(work, upstream, port):
                    stage(signals, browser, "legacy-detail")
                cli(db, store, "migrate", "up")
                with candidate(db, store, WEB_ROOT=str(web), **OPTIONS) as upstream:
                    with serve(work, upstream + "/api", port):
                        stage(signals, browser, "returned-rust")
                assert browser.result(timeout=12) == 0
            finally:
                (signals / "stop").touch()


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--evidence", required=True)
    parser.add_argument("--width", type=int, choices=(390, 1366), default=390)
    main(parser.parse_args())
