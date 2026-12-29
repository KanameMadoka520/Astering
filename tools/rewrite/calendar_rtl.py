"""Verify right-to-left calendar navigation on a frozen local build."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, candidate_binary, database, verify_lab


def register(api):
    user = dict(signup(), language="ar-SA")
    uid = call(api, "/register", 201, data=user)["id"]
    credentials = {field: user[field] for field in ("username", "password")}
    token = call(api, "/login", data=credentials)["token"]
    account = call(api, "/user", token=token)
    assert account["id"] == uid and account["settings"]["language"] == "ar-SA"
    project = call(api, "/projects", 201, token=token, data={"title": "Marine observation"})["id"]
    tasks = []
    for title, day, start, end in (
        ("Projects · 7", "2027-01-07", "09:15", "10:30"),
        ("فحص منظار المحطة", "2027-01-07", "20:00", "21:00"),
        ("Calibration sheet", "2027-01-08", "08:00", "10:00"),
        ("Earlier observations", "2027-01-02", "08:00", "10:00"),
        ("Later observations", "2027-01-14", "08:00", "10:00"),
    ):
        fields = dict(title=title, start_date=f"{day}T{start}:00Z", end_date=f"{day}T{end}:00Z")
        task = call(api, f"/projects/{project}/tasks", 201, token=token, data=fields)
        tasks.append(dict(id=task["id"], title=title))
    return dict(credentials, uid=uid, project=project, tasks=tasks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    args = parser.parse_args()
    if not re.fullmatch(r"calendar-rtl-[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("Expected a unique calendar-rtl evidence name")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = preview_root(args.bundle)
    evidence = lab / args.evidence
    evidence.mkdir()
    for path in (candidate_binary(), bundle / "index.html", bundle / ".vite" / "manifest.json"):
        print(path.name, sha256(path.read_bytes()).hexdigest(), flush=True)
    with TemporaryDirectory(prefix="a3-calendar-rtl-", dir=lab) as temp, database("b") as db:
        files = Path(temp)
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
            inputs = dict(
                base=origin, evidence=str(evidence), users=[register(origin + "/api")], engine="chromium"
            )
            return browser_test(
                origin,
                "tests/calendar-flow-rtl.mjs",
                cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                isolated=True,
                payload=json.dumps(inputs),
            )


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
