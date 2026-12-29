"""Read and replay a synthetic manual-run receipt after a same-document navigation."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate, sql


def journey(lab, web, evidence, expectation, width):
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0",
                    JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0")
    with TemporaryDirectory(prefix="a3-manual-receipt-") as temp, database("c") as db:
        files = Path(temp) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        owner = dict(signup(), language="en")
        other = dict(signup(), language="en")

        def observer(api, person):
            return call(api, "/login", data={key: person[key] for key in ("username", "password")})["token"]

        def make_plan(api, person, title):
            call(api, "/register", 201, data=person)
            token = observer(api, person)
            plan = call(api, "/ai/automations", 201, token=token, data=dict(
                title=title, prompt="No actions are configured.", kind="agent",
                enabled=False, timezone="UTC", schedule=dict(kind="daily", time="09:00"),
                max_runtime_seconds=60, notify_on_success=False, notify_on_failure=False,
                options=dict(mode="read", approval="review", allow_delete=False, project_id=0,
                             connection_id="", max_rounds=6, max_operations=8, timeout_seconds=45,
                             token_budget=0, mcp_server_ids=[], write_project_ids=[],
                             tool_modules=dict(project_tasks="off", notes="off", compass="off")),
            ))
            assert plan["enabled"] is False and plan["next_run"] is None
            path = "/ai/automations/" + plan["id"]
            assert call(api, path + "/runs", token=token)["total"] == 0
            return path

        with candidate(db, files, **settings, **same_origin()) as base:
            api = base + "/api"
            path = make_plan(api, owner, "North receipt verification fixture")
            other_path = make_plan(api, other, "South receipt verification fixture")
            env = browser_env(lab, "chromium")
            env.update(AUTOMATION_RECEIPT_PLAN=path.split("/")[-1],
                       AUTOMATION_RECEIPT_OTHER_PLAN=other_path.split("/")[-1],
                       AUTOMATION_RECEIPT_EXPECT=expectation, AUTOMATION_RECEIPT_WIDTH=str(width))
            code = browser_test(base, "tests/automation-receipt-navigation.mjs", cwd=ROOT / "web",
                                env=env, isolated=True, timeout=100, payload=json.dumps(dict(
                                    base=base, users=[owner, other], evidence=str(evidence), engine="chromium",
                                )))
            if code:
                raise SystemExit(code)

        # A fresh process must validate the persisted ledger, with the original
        # run IDs and durable mapping for the discarded first response.
        result = json.loads((evidence / "browser.json").read_text())
        with candidate(db, files, **settings, **same_origin()) as base:
            api = base + "/api"
            token = observer(api, owner)
            other_token = observer(api, other)
            replay = call(api, path + "/run", 201, token=token,
                          data=dict(request_id=result["first_request"]))
            assert replay["id"] == result["run_ids"][-1]
            history = call(api, path + "/runs", token=token)
            assert history["total"] == 4
            assert [row["id"] for row in history["items"]] == result["run_ids"]
            for row in history["items"]:
                assert row["trigger"] == "manual" and row["status"] == "failed"
                assert row["error_code"] == "MODEL_NOT_CONFIGURED" and not row["conversation_id"]
                assert row["notification_status"] == "none"
            plan = call(api, path, token=token)
            assert plan["enabled"] is False and plan["next_run"] is None
            assert call(api, "/ai/conversations", token=token)["total"] == 0
            call(api, path + "/runs", 404, token=other_token)
            assert call(api, other_path + "/runs", token=other_token)["total"] == 0
            assert call(api, "/ai/conversations", token=other_token)["total"] == 0
            notices = sql(db, "SELECT count(*) FROM notifications WHERE name = 'ai.automation'")
            assert re.search(r"^\s*0\s*$", notices, re.MULTILINE)
            result.update(persisted_runs=history["total"], durable_same_request=True,
                          scheduled_runs=0, notifications=0, conversations=0)
            print("Fresh Rust process: original request ID returns the same receipt, four manual rows for A, none for B, zero notifications", flush=True)
    (evidence / "result.json").write_text(json.dumps(result, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("--expect", choices=("baseline", "fixed"), required=True)
    parser.add_argument("--width", type=int, choices=(390, 1366), default=1366)
    parser.add_argument("--web", type=Path, help="frozen build under the isolated lab, default pw294z-web")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"automation-receipt-nav-[a-zA-Z0-9-]+", args.name)
    binary = candidate_binary().resolve(strict=True)
    assert binary.parent.name == "opt291"
    web = (args.web or lab / "pw294z-web").resolve(strict=True)
    manifest = web / ".vite/manifest.json"
    assert web != lab and web.is_relative_to(lab) and manifest.is_file()
    evidence = lab / args.name
    evidence.mkdir()
    build = dict(profile=binary.parent.name, web=web.name, engine="chromium", width=args.width, expectation=args.expect)
    for key, path in (("app_sha256", binary), ("manifest_sha256", manifest)):
        with path.open("rb") as source:
            build[key] = file_digest(source, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(build, indent=2) + "\n")
    status = 1
    try:
        journey(lab, web, evidence, args.expect, args.width)
        status = 0
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
