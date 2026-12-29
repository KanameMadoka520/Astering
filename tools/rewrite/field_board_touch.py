"""Record real mobile board movement on a disposable Rust and Vite site."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory

from account_flow import terminate
from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate

BASELINE_BUNDLE = "pw305f"
PROFILES = {BASELINE_BUNDLE: "opt297", "pw309touch": "opt304"}
TITLE = "海岸站巡检"
SOURCE = "准备巡检"
DESTINATION = "待复核"
TASK = "复核北塔防水接缝"
DESCRIPTION = "检查北塔平台的三处防水接缝，并把现场照片交给值班同事。"


def fixtures(base, delayed):
    user = signup()
    user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
    auth = dict(username=user["username"], password=user["password"])
    token = call(base + "/api", "/login", data=auth)["token"]

    def create(path, **data):
        return call(base + "/api", path, 201, token=token, data=data)

    project = create("/projects", title=TITLE, description="海岸站本周的设备检查和交接安排。")
    path = f"/projects/{project['id']}"
    view = next(v for v in project["views"] if v["view_kind"] == "kanban")
    buckets = f"{path}/views/{view['id']}/buckets"
    initial = call(base + "/api", buckets, token=token)["items"]
    first = next(row for row in initial if row["id"] == view["default_bucket_id"])
    source = create(buckets, title=SOURCE, position=first["position"] + 1)
    dest = create(buckets, title=DESTINATION, position=first["position"] + 2)
    task = create(path + "/tasks", title=TASK, description=DESCRIPTION, bucket_id=source["id"])
    create(path + "/tasks", title="清点备用电池", bucket_id=source["id"])
    anchor = create(path + "/tasks", title="核对桥面巡检照片", bucket_id=dest["id"])
    result = dict(user=user, project=project, view=view, source=source, destination=dest, task=task, anchor=anchor)
    if delayed:
        other = create(buckets, title="等待排班", position=first["position"] + 3)
        other_task = create(path + "/tasks", title="确认下周登塔时段", bucket_id=other["id"])
        result.update(other=other, otherTask=other_task)
    return result


def run(width, target, env, web, record, scenario):
    config = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                  WEBHOOKS_ENABLED="false", JOBS_AUTOMATIONS="0", JOBS_MAIL="0", JOBS_REMINDERS="0",
                  JOBS_NOTIFICATION_MAIL="0", JOBS_BARK="0")
    with TemporaryDirectory(prefix="a3-field-board-touch-") as temp, database("c") as db:
        files = Path(temp) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        with candidate(db, files, **config, **same_origin()) as base:
            payload = fixtures(base, delayed=scenario == "delayed")
            payload.update(base=base, evidence=str(target), width=width, height=844 if width == 390 else 640,
                           static=width == 320, record=record, scenario=scenario)
            status = browser_test(base, "tests/field-board-touch.mjs", cwd=ROOT / "web", env=env,
                                  timeout=100, isolated=True, payload=json.dumps(payload))
            if status:
                raise SystemExit(status)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("--bundle", choices=PROFILES, default=BASELINE_BUNDLE)
    parser.add_argument("--scenario", choices=("baseline", "fixed", "delayed"), default="baseline",
                        help="manual target selection, automatic target landing, or delayed delivery")
    parser.add_argument("--width", type=int, action="append", choices=(390, 320))
    parser.add_argument("--smoke", action="store_true", help="exercise both paths without video pauses")
    args = parser.parse_args()
    assert re.fullmatch(r"field-board-touch[0-9]{3}[a-z]", args.evidence)
    profile = PROFILES[args.bundle]
    assert os.environ.get("ASTERING_TEST_PROFILE") == profile
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    checks = ("bundle", "worker") if args.bundle == BASELINE_BUNDLE else ("bundle",)
    for kind in checks:
        assert (lab / f"{args.bundle}-{kind}.exit").read_text().strip() == "0"
    available = int(next(line.split()[1] for line in Path("/proc/meminfo").read_text().splitlines()
                         if line.startswith("MemAvailable:")))
    assert available >= 5 * 1024 * 1024, "Recording requires at least 5 GiB available memory"
    widths = args.width or ([390] if args.scenario == "delayed" else [390, 320])
    assert len(set(widths)) == len(widths)
    evidence = lab / args.evidence
    evidence.mkdir()
    build = dict(profile=profile, bundle=args.bundle, widths=widths, record=not args.smoke, scenario=args.scenario)
    for key, path in (("binary_sha256", candidate_binary().resolve(strict=True)),
                      ("manifest_sha256", web / ".vite/manifest.json")):
        with path.open("rb") as stream:
            build[key] = file_digest(stream, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(build, indent=2) + "\n")
    env = browser_env(lab, "chromium")
    status = 1
    try:
        for width in widths:
            target = evidence / str(width)
            target.mkdir()
            run(width, target, env, web, not args.smoke, args.scenario)
        status = 0
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
