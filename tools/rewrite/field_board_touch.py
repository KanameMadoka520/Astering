"""Record real board movement on a disposable Rust and Vite site."""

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
HEIGHTS = {390: 844, 320: 640, 1366: 850}
DESKTOP = ("desktop", "desktop-observe", "desktop-reconcile")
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
            payload.update(base=base, evidence=str(target), width=width, height=HEIGHTS[width],
                           static=width == 320, record=record, scenario=scenario)
            status = browser_test(base, "tests/field-board-touch.mjs", cwd=ROOT / "web", env=env,
                                  timeout=100, isolated=True, payload=json.dumps(payload))
            if status:
                raise SystemExit(status)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("--bundle", default=BASELINE_BUNDLE)
    parser.add_argument("--profile", help="expected optimized profile, matching ASTERING_TEST_PROFILE")
    parser.add_argument("--app-sha256", help="optional expected SHA-256 of the frozen Rust binary")
    parser.add_argument("--manifest-sha256", help="optional expected SHA-256 of the frozen Vite manifest")
    parser.add_argument("--scenario", choices=("baseline", "fixed", "delayed", *DESKTOP),
                        default="baseline", help="select a mobile or desktop drag rehearsal")
    parser.add_argument("--width", type=int, action="append", choices=HEIGHTS)
    parser.add_argument("--smoke", action="store_true", help="exercise the selected path without recording or video pauses")
    args = parser.parse_args()
    assert re.fullmatch(r"field-board-touch[0-9]{3}[a-z]", args.evidence)
    profile = os.environ.get("ASTERING_TEST_PROFILE", "")
    assert re.fullmatch(r"opt[0-9]+[a-z0-9-]*", profile)
    assert args.profile is None or profile == args.profile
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
    desktop = args.scenario in DESKTOP
    default_widths = [1366] if desktop else ([390] if args.scenario == "delayed" else [390, 320])
    widths = args.width or default_widths
    assert len(set(widths)) == len(widths)
    assert all((width == 1366) == desktop for width in widths)
    evidence = lab / args.evidence
    evidence.mkdir()
    build = dict(profile=profile, bundle=args.bundle, widths=widths, record=not args.smoke, scenario=args.scenario)
    for key, path, expected in (("binary_sha256", candidate_binary().resolve(strict=True), args.app_sha256),
                                ("manifest_sha256", web / ".vite/manifest.json", args.manifest_sha256)):
        with path.open("rb") as stream:
            build[key] = file_digest(stream, "sha256").hexdigest()
        assert expected is None or build[key] == expected, f"Frozen artifact differs from {key}"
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
