"""Rehearse lost schedule creation replies on an isolated Rust and Vite site."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory
from uuid import uuid4

import requests

from account_flow import terminate
from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import baseline, call, signup
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate, sql


def probe_old_path(api):
    user = dict(signup(), language="en")
    call(api, "/register", 201, data=user)
    token = call(api, "/login", data={key: user[key] for key in ("username", "password")})["token"]
    spec = dict(title="Disabled route probe", prompt="Synthetic route check", kind="reminder", timezone="UTC",
                schedule=dict(kind="daily", time="09:00"), enabled=False, max_runtime_seconds=3600,
                notify_on_success=False, notify_on_failure=False)
    plan = call(api, "/ai/automations", 201, token=token, data=spec)
    headers = {"Authorization": "Bearer " + token, "Idempotency-Key": str(uuid4())}
    with requests.Session() as client:
        client.trust_env = False
        reply = client.post(api + "/v2/ai/automations/with-receipt", json=spec, headers=headers,
                            allow_redirects=False, timeout=12)
    book = call(api, "/ai/automations", token=token)
    runs = call(api, "/ai/automations/" + plan["id"] + "/runs", token=token)["total"]
    return dict(status=reply.status_code, plans=book["total"], runs=runs,
                only_control=[p["id"] for p in book["items"]] == [plan["id"]])


def old_wires(evidence):
    results = {}
    with TemporaryDirectory(prefix="a3-old-schedule-wires-") as temp:
        legacy_files = Path(temp) / "legacy"
        legacy_files.mkdir()
        with database("a") as db, baseline(db, legacy_files) as api:
            results[".81"] = probe_old_path(api)
            results[".81"]["notifications"] = int(sql(db, "SELECT count(*) FROM notifications"))
        files = Path(temp) / "rust"
        files.mkdir()
        with database("c") as db:
            cli(db, files, "migrate", "init")
            cli(db, files, "migrate", "up")
            with candidate(db, files, SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                           WEBHOOKS_ENABLED="false", JOBS_AUTOMATIONS="0", JOBS_REMINDERS="0", JOBS_MAIL="0",
                           JOBS_BARK="0", JOBS_NOTIFICATION_MAIL="0", **same_origin()) as base:
                results["opt304"] = probe_old_path(base + "/api")
                results["opt304"]["notifications"] = int(sql(db, "SELECT count(*) FROM notifications"))
    (evidence / "old-wires.json").write_text(json.dumps(results, indent=2) + "\n")
    assert all(row["status"] in (404, 405) and row["only_control"] and row["plans"] == 1 and row["runs"] == 0
               and row["notifications"] == 0
               for row in results.values())
    return 0


def run(lab, evidence, web, width, mode):
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0",
                    JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0")
    with TemporaryDirectory(prefix="a3-schedule-creation-") as temp, database("c") as db:
        files = Path(temp) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        cli(db, files, "migrate", "status")
        revisions = int(sql(db, "SELECT count(*) FROM public.astering_schema_versions"))
        assert revisions >= (12 if mode == "fixed" else 1)
        users = [dict(signup(), language="en") for _ in range(2)]
        with candidate(db, files, **settings, **same_origin()) as base:
            api = base + "/api"
            for person in users:
                call(api, "/register", 201, data=person)
            expected_flag = mode == "fixed"
            info = call(api, "/info")
            assert (info.get("automation_creation_receipts") is True) == expected_flag
            assert (info.get("creation_receipt_paths") is True) == expected_flag
            env = browser_env(lab, "chromium")
            env.update(AUTOMATION_CREATION_MODE=mode, AUTOMATION_CREATION_WIDTH=str(width))
            status = browser_test(
                base, "tests/automation-creation.mjs", cwd=ROOT / "web", env=env, timeout=155, isolated=True,
                payload=json.dumps(dict(base=base, evidence=str(evidence), engine="chromium", users=users)),
            )
            if status:
                return status
        with candidate(db, files, **settings, **same_origin()) as base:
            api = base + "/api"
            counts = []
            for person in users:
                token = call(api, "/login", data={key: person[key] for key in ("username", "password")})["token"]
                plans = call(api, "/ai/automations?per_page=20", token=token)
                for plan in plans["items"]:
                    assert call(api, "/ai/automations/" + plan["id"] + "/runs", token=token)["total"] == 0
                assert call(api, "/ai/conversations", token=token)["total"] == 0
                counts.append(plans["total"])
            assert counts == [{"baseline": 2, "fixed": 7, "compatibility": 1, "rollover": 1}[mode], 0]
            assert re.fullmatch(r"\s*0\s*", sql(db, "SELECT count(*) FROM notifications"))
            (evidence / "server.json").write_text(json.dumps(dict(plan_counts=counts, runs=0, notifications=0,
                                                                conversations=0, advertised=expected_flag,
                                                                schema_revisions=revisions, restarted=True)) + "\n")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("--bundle", default="pw314wp")
    parser.add_argument("--width", type=int, choices=(390, 1366), default=1366)
    parser.add_argument("--mode", choices=("baseline", "fixed", "compatibility", "old-wires", "rollover"), required=True)
    args = parser.parse_args()
    assert re.fullmatch(r"automation-creation[0-9]{3}[a-z]", args.evidence)
    profile = os.environ.get("ASTERING_TEST_PROFILE", "")
    assert re.fullmatch(r"(?:gate|opt)[0-9]+[a-z0-9-]*", profile)
    if args.mode in ("baseline", "old-wires"):
        assert (profile, args.bundle) == ("opt304", "pw314wp")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
    evidence = lab / args.evidence
    evidence.mkdir()
    build = dict(profile=profile, bundle=args.bundle, width=args.width, mode=args.mode)
    for key, path in (("binary_sha256", candidate_binary().resolve(strict=True)),
                      ("manifest_sha256", web / ".vite/manifest.json")):
        with path.open("rb") as stream:
            build[key] = file_digest(stream, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(build, indent=2) + "\n")
    status = 1
    try:
        status = old_wires(evidence) if args.mode == "old-wires" else run(lab, evidence, web, args.width, args.mode)
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
    if status:
        raise SystemExit(status)


if __name__ == "__main__":
    main()
