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
from browser_bandwidth import Link
from browser_loopback import browser_test
from entry_contract import call, signup
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate, sql


def observer(api, person):
    return call(api, "/login", data={key: person[key] for key in ("username", "password")})["token"]


def make_plan(api, token, title):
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


def verify_rows(rows):
    for row in rows:
        assert row["trigger"] == "manual" and row["status"] == "failed"
        assert row["error_code"] == "MODEL_NOT_CONFIGURED" and not row["conversation_id"]
        assert row["notification_status"] == "none"


def verify_no_effects(db, api, owner, other, other_path, result):
    assert call(api, "/ai/conversations", token=owner)["total"] == 0
    assert call(api, other_path + "/runs", token=other)["total"] == 0
    assert call(api, "/ai/conversations", token=other)["total"] == 0
    notices = sql(db, "SELECT count(*) FROM notifications WHERE name = 'ai.automation'")
    assert re.search(r"^\s*0\s*$", notices, re.MULTILINE)
    result.update(scheduled_runs=0, notifications=0, conversations=0)


def verify_navigation(api, owner, other, path, result):
    replay = call(api, path + "/run", 201, token=owner, data=dict(request_id=result["first_request"]))
    assert replay["id"] == result["run_ids"][-1]
    history = call(api, path + "/runs", token=owner)
    assert history["total"] == 4
    assert [row["id"] for row in history["items"]] == result["run_ids"]
    verify_rows(history["items"])
    plan = call(api, path, token=owner)
    assert plan["enabled"] is False and plan["next_run"] is None
    call(api, path + "/runs", 404, token=other)
    result.update(persisted_runs=history["total"], durable_same_request=True)
    print("Fresh Rust process: original request ID returns the same receipt, four manual rows for A, none for B, zero notifications", flush=True)


def verify_revision(api, owner, other, paths, result):
    for name, path in paths.items():
        source = result["cases"][name]
        plan = call(api, path, token=owner)
        assert plan["enabled"] is False and plan["next_run"] is None
        assert plan["revision"] == source["final_revision"]
        body = source["request"]
        # The edit/delete revision and invalid explicit values cannot trigger
        # a run. Even a matching receipt must not hide an invalid command.
        for patch in ({"expected_revision": plan["revision"]}, {"plan_revision": None},
                      {"plan_revision": 0}, {"plan_revision": "1"}):
            call(api, path + "/run", 422, token=owner, data={"request_id": body["request_id"], **patch})
        call(api, path + "/run", 404, token=other, data=body)
        if name == "changed":
            call(api, path + "/run", 409, token=owner, data=body)
        else:
            replay = call(api, path + "/run", 201, token=owner, data=body)
            assert replay["id"] == source["receipt_id"]
            assert replay["automation_revision"] == body["plan_revision"]
        history = call(api, path + "/runs", token=owner)
        assert history["total"] == (0 if name == "changed" else 1)
        assert [row["id"] for row in history["items"]] == ([source["receipt_id"]] if source["receipt_id"] else [])
        verify_rows(history["items"])
        call(api, path + "/runs", 404, token=other)
    result["persisted_runs"] = dict(unchanged=1, changed=0, committed=1, other=0)
    print("Fresh Rust process: unchanged 1, revised before submission 0, committed before revision 1; unrelated account denied", flush=True)


def journey(lab, web, evidence, expectation, width, engine, weak):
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

        with candidate(db, files, **settings, **same_origin()) as base:
            api = base + "/api"
            for person in (owner, other):
                call(api, "/register", 201, data=person)
            token = observer(api, owner)
            other_token = observer(api, other)
            other_path = make_plan(api, other_token, "South receipt verification fixture")
            env = browser_env(lab, engine)
            env.update(AUTOMATION_RECEIPT_OTHER_PLAN=other_path.split("/")[-1],
                       AUTOMATION_RECEIPT_EXPECT=expectation, AUTOMATION_RECEIPT_WIDTH=str(width))
            if expectation == "revision":
                paths = {name: make_plan(api, token, title) for name, title in (
                    ("unchanged", "Unchanged draft plan"), ("changed", "Editable draft plan"),
                    ("committed", "Committed receipt plan"),
                )}
                env["AUTOMATION_RECEIPT_PLANS"] = json.dumps(paths)
                script = "tests/automation-receipt-revision.mjs"
            else:
                path = make_plan(api, token, "North receipt verification fixture")
                env["AUTOMATION_RECEIPT_PLAN"] = path.split("/")[-1]
                script = "tests/automation-receipt-navigation.mjs"
            code = browser_test(base, script, cwd=ROOT / "web", link=Link() if weak else None,
                                env=env, isolated=True, timeout=170 if weak else 100, payload=json.dumps(dict(
                                    base=base, users=[owner, other], evidence=str(evidence), engine=engine,
                                )))
            if code:
                raise SystemExit(code)

        # A fresh process reads only the durable receipt and request ledger.
        result = json.loads((evidence / "browser.json").read_text())
        with candidate(db, files, **settings, **same_origin()) as base:
            api = base + "/api"
            token = observer(api, owner)
            other_token = observer(api, other)
            if expectation == "revision":
                verify_revision(api, token, other_token, paths, result)
            else:
                verify_navigation(api, token, other_token, path, result)
            verify_no_effects(db, api, token, other_token, other_path, result)
    (evidence / "result.json").write_text(json.dumps(result, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("--expect", choices=("baseline", "fixed", "revision"), required=True)
    parser.add_argument("--width", type=int, choices=(320, 390, 1366), default=1366)
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--weak", action="store_true", help="share a 768 kbit/s link with 180 ms added RTT")
    parser.add_argument("--web", type=Path, help="frozen build under the isolated lab")
    args = parser.parse_args()
    if args.expect != "revision" and (args.engine != "chromium" or args.width == 320):
        parser.error("--width 320 and non-Chromium engines require --expect revision")
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"automation-receipt-nav-[a-zA-Z0-9-]+", args.name)
    binary = candidate_binary().resolve(strict=True)
    profile = binary.parent.name
    if args.expect == "revision":
        revision_builds = {
            "gate304": ("gate304-build.exit", "pw304v"),
            "opt351": ("gate351b-build.exit", "pw351arelease"),
        }
        assert profile in revision_builds
        build_exit, bundle = revision_builds[profile]
        assert (lab / build_exit).read_text().strip() == "0"
        assert (lab / f"{bundle}-bundle.exit").read_text().strip() == "0"
        default_web = lab / "board/bundles" / bundle
    else:
        assert profile == "opt291"
        default_web = lab / "pw294z-web"
    web = (args.web or default_web).resolve(strict=True)
    manifest = web / ".vite/manifest.json"
    assert web != lab and web.is_relative_to(lab) and manifest.is_file()
    evidence = lab / args.name
    evidence.mkdir()
    build = dict(profile=profile, web=web.name, engine=args.engine, width=args.width,
                 expectation=args.expect, weak=args.weak)
    for key, path in (("app_sha256", binary), ("manifest_sha256", manifest)):
        with path.open("rb") as source:
            build[key] = file_digest(source, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(build, indent=2) + "\n")
    status = 1
    try:
        journey(lab, web, evidence, args.expect, args.width, args.engine, args.weak)
        status = 0
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
