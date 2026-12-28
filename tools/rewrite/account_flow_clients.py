"""Compare settings and local protocol clients on isolated reference copies."""

import argparse
from contextlib import nullcontext
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory

from account_flow import candidate, mailbox, previous, terminate
from access_flow import candidate_with_flags, previous_with_flags
from identity_contract import LIMITS
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql


def exercise(version, args, evidence):
    keys = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
            "XDG_RUNTIME_DIR", "XDG_DATA_DIRS", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
            "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    env = {key: os.environ[key] for key in keys if key in os.environ}
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
    if args.engine == "webkit" and (launcher := evidence.parent / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(launcher)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        if args.suite == "feeds":
            assert sql(db, """INSERT INTO notifications(name,project_id,notifiable_id,notification,created)
                SELECT 'task.created',9,u.id,
                jsonb_build_object('task',jsonb_build_object('id',t.id,'title','Private synthetic feed witness'),'doer',jsonb_build_object('id',u.id)),
                now() FROM users u CROSS JOIN LATERAL (SELECT id FROM tasks WHERE project_id=9 LIMIT 1) t
                WHERE u.username='mapper' RETURNING 1""") == "1"
        elif args.suite == "sessions":
            assert sql(db, """WITH fixture AS (
                INSERT INTO users(username,password,email,issuer,created,updated)
                SELECT 'sessions-witness',password,'sessions-witness@example.test','local',now(),now()
                FROM users WHERE username='mapper' RETURNING id
            ), added AS (
                INSERT INTO sessions(id,user_id,token_hash,device_info,ip_address,last_active,created)
                SELECT gen_random_uuid()::text,u.id,'inert-pagination-'||n,'Dormant synthetic device '||n,
                    '192.0.2.'||n,now() - n*interval '1 hour',now() - n*interval '1 hour'
                FROM fixture u CROSS JOIN generate_series(1,5) n RETURNING id
            ) SELECT count(*) FROM added""") == "5"
        elif args.suite == "deletion":
            assert sql(db, """INSERT INTO users(username,password,email,issuer,timezone,created,updated)
                SELECT 'retirement-witness',password,'retirement-witness@example.test','local','Asia/Shanghai',now(),now()
                FROM users WHERE username='mapper' RETURNING 1""") == "1"
        elif args.suite == "caldav-page":
            assert sql(db, """INSERT INTO users(username,password,email,issuer,created,updated)
                SELECT 'caldav-page-witness',password,'caldav-page-witness@example.test','local',now(),now()
                FROM users WHERE username='mapper' RETURNING 1""") == "1"
        files = root / "files"
        files.mkdir()
        flags = dict(SERVICE_ENABLECALDAV="true", **LIMITS)
        if args.suite in ("sessions", "caldav-page"):
            flags["SERVICE_MAXITEMSPERPAGE"] = "5"
        uses_mail = args.suite == "deletion"
        if uses_mail:
            service = (previous(db, files, True) if version == "legacy"
                       else candidate(db, files, preview_root(args.bundle), True))
        else:
            service = (previous_with_flags(db, flags) if version == "legacy"
                       else candidate_with_flags(db, files, args.bundle, flags))
        with service as (origin, smtp), (mailbox(smtp) if uses_mail else nullcontext("")) as inbox:
            output = evidence / version
            output.mkdir()
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, ACCOUNT_CLIENTS_EVIDENCE=str(output),
                       ACCOUNT_VERSION=version, ACCOUNT_CLIENTS_SUITE=args.suite, ENGINE=args.engine,
                       ACCOUNT_LOSE_RECEIPTS="1" if args.lose_receipts else "0",
                       ACCOUNT_TEST_MAILBOX=inbox,
                       SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"])
            return subprocess.run(["node", "tests/account-flow-clients.mjs"], cwd=ROOT / "web",
                                  env=env, timeout=300).returncode


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("suite", choices=("caldav", "caldav-page", "feeds", "sessions", "deletion"))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--lose-receipts", action="store_true")
    args = parser.parse_args()
    if args.lose_receipts and (args.suite != "deletion" or args.version != "candidate"):
        parser.error("Lost receipts require the isolated candidate deletion flow")
    verify_lab()
    assert re.fullmatch(r"account-flow-(?:caldav|feeds|sessions|deletion)-[a-z0-9-]+", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    statuses = [exercise(version, args, evidence) for version in versions]
    raise SystemExit(any(statuses))
