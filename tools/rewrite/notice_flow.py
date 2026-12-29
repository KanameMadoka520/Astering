"""Exercise the normal notification UI and Rust service with isolated accounts."""

import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
from queue import Queue
import socket
from socketserver import ThreadingTCPServer
import subprocess
from tempfile import TemporaryDirectory
from threading import Event, Thread

from archive_http import cli
from browser_accounts import proxy
from browser_env import browser_env
from entry_contract import call, signup
from mail_queue import Relay
from restore import ROOT, database, verify_lab
from traffic_http import candidate, sql


def address():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return f"127.0.0.1:{listener.getsockname()[1]}"


@contextmanager
def smtp():
    with ThreadingTCPServer(("127.0.0.1", 0), Relay) as relay:
        relay.events = Queue()
        relay.proceed = Event()
        relay.proceed.set()
        relay.next = "ok"
        worker = Thread(target=relay.serve_forever, daemon=True)
        worker.start()
        try:
            yield relay
        finally:
            relay.shutdown()
            worker.join(5)


def assert_journey_rows(db, suite, users):
    # Verify counts independently of the notification list and device API.
    owner, event, read_count = {
        "access": (1, "task.comment", 0),
        "comment": (1, "task.comment", 1),
        "automation": (0, "ai.automation", 2),
    }[suite]
    uid = int(users[owner]["uid"])
    assert sql(db, f"""
        SELECT count(*) || ':' || count(*) FILTER (WHERE read_at > timestamp '0001-01-01')
        FROM notifications WHERE notifiable_id={uid} AND name='{event}'
    """) == f"2:{read_count}"
    print("PASS verified notification row count and read state in temporary PostgreSQL", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "suite", choices=("comment", "inbox", "mail", "bark", "replay", "accounts", "automation", "access"),
    )
    parser.add_argument("bundle", type=Path)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    evidence = args.evidence.resolve()
    assert bundle != lab and bundle.is_relative_to(lab) and (bundle / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in bundle.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir()
    with database("c") as db, TemporaryDirectory(prefix="a3-notice-") as temporary:
        files = Path(temporary) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        assert sql(db, "SELECT to_regprocedure('astering_realtime_signal()') IS NOT NULL") == "t"
        users = [dict(signup(), language="en") for _ in range(3)]
        if args.suite == "mail":
            users[1]["email"] = "guest@example.test"
        interface = address()
        common = dict(
            WEB_ROOT=str(bundle), SERVICE_ENABLEREGISTRATION="true", SERVICE_ENABLELINKSHARING="true",
            WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90", SERVICE_INTERFACE=interface,
            SERVICE_PUBLICURL=f"http://{interface}/",
        )
        with candidate(db, files, MAILER_ENABLED="false", **common) as base:
            for user in users:
                user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
        trusted = None
        if args.suite == "accounts":
            trusted = address()
            common.update(
                SERVICE_PUBLICURL=f"https://{trusted}/", SERVICE_IPEXTRACTIONMETHOD="xff",
                SERVICE_TRUSTEDPROXIES="127.0.0.1/32",
            )
        with (smtp() if args.suite == "mail" else nullcontext()) as relay:
            settings = dict(MAILER_ENABLED="false")
            if args.suite == "automation":
                settings["JOBS_AUTOMATIONS"] = "1"
            if relay:
                settings = dict(
                    MAILER_ENABLED="true", MAILER_HOST="127.0.0.1", MAILER_PORT=str(relay.server_address[1]),
                    MAILER_AUTHTYPE="none", MAILER_FROMEMAIL="sender@example.test",
                    SETTINGS_ADMIN_IDS=str(users[0]["uid"]), SUPERADMIN_IDS=str(users[2]["uid"]), JOBS_MAIL="1",
                )
            with candidate(db, files, **common, **settings) as base:
                tunnel = proxy(Path(temporary), int(trusted.split(":")[1]), base) if trusted else nullcontext()
                with tunnel:
                    result = subprocess.run(
                        ["node", f"tests/notice-{args.suite}.mjs"],
                        input=json.dumps(dict(
                            base=f"https://{trusted}" if trusted else base,
                            evidence=str(evidence), users=users, engine=args.engine,
                        )),
                        text=True, env=browser_env(lab, args.engine), cwd=ROOT / "web", timeout=210, check=False,
                    )
                if relay and result.returncode == 0:
                    assert relay.events.get(timeout=12) == "data"
                    print("PASS verified message acceptance by an isolated SMTP relay", flush=True)
                if args.suite in ("access", "comment", "automation") and result.returncode == 0:
                    assert_journey_rows(db, args.suite, users)
                return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
