"""Exercise keyboard and native horizontal scrolling on a private candidate board."""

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
from restore import candidate_binary, database, verify_lab
from traffic_http import candidate


def fixture(base, locale):
    api = base + "/api"
    user = dict(signup(), language=locale)
    call(api, "/register", 201, data=user)
    login = {key: user[key] for key in ("username", "password")}
    token = call(api, "/login", data=login)["token"]
    assert call(api, "/user", token=token)["settings"]["language"] == locale

    def create(path, **data):
        return call(api, path, 201, token=token, data=data)

    project = create("/projects", title="Coastal test board")
    view = next(item for item in project["views"] if item["view_kind"] == "kanban")
    buckets = f"/projects/{project['id']}/views/{view['id']}/buckets"
    lanes = sorted(call(api, buckets, token=token)["items"], key=lambda lane: lane["position"])
    position = lanes[-1]["position"]
    lanes.extend(
        create(buckets, title=f"Sector {index}", position=position + index * 65536)
        for index in range(1, 7)
    )
    return dict(
        locale=locale,
        login=login,
        route=f"/projects/{project['id']}/{view['id']}",
        lanes=[lane["id"] for lane in lanes],
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", help="frozen lab bundle name")
    parser.add_argument("evidence", help="new directory name under ASTERING_LAB_DIR")
    args = parser.parse_args()
    if not re.fullmatch(r"board-direction-[a-z0-9-]+", args.evidence):
        parser.error(
            "evidence name must start with board-direction- and use lowercase letters, digits or hyphens"
        )
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
    evidence = lab / args.evidence
    evidence.mkdir()
    build = dict(profile=os.environ["ASTERING_TEST_PROFILE"], bundle=args.bundle)
    for label, path in (
        ("app_sha256", candidate_binary()),
        ("manifest_sha256", web / ".vite/manifest.json"),
    ):
        with path.open("rb") as stream:
            build[label] = file_digest(stream, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(build, indent=2) + "\n")
    config = dict(
        WEB_ROOT=str(web),
        SERVICE_ENABLEREGISTRATION="true",
        MAILER_ENABLED="false",
        WEBHOOKS_ENABLED="false",
        JOBS_AUTOMATIONS="0",
        JOBS_MAIL="0",
        JOBS_REMINDERS="0",
        JOBS_NOTIFICATION_MAIL="0",
        JOBS_BARK="0",
    )
    status = 1
    try:
        with TemporaryDirectory(prefix="a3-board-direction-") as work, database("c") as db:
            files = Path(work) / "files"
            files.mkdir()
            cli(db, files, "migrate", "init")
            cli(db, files, "migrate", "up")
            with candidate(db, files, **config, **same_origin()) as base:
                accounts = [fixture(base, locale) for locale in ("ar-SA", "en")]
                payload = json.dumps(dict(base=base, accounts=accounts, evidence=str(evidence)))
                status = browser_test(
                    base,
                    "tests/board-direction.mjs",
                    cwd=Path(__file__).resolve().parents[2] / "web",
                    env=browser_env(lab, "chromium"),
                    isolated=True,
                    timeout=65,
                    payload=payload,
                )
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
