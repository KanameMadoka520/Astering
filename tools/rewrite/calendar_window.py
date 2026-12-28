"""Compare every calendar page in disposable .81 and Rust databases and the opt-in grouping."""

import argparse
import os
from pathlib import Path
import signal
import re
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlencode, urlsplit

from automation_contract import login
from browser_apps import app_copy
from browser_env import browser_env
from drive_flow import terminate
from preview import preview_root
from restore import ROOT, database, dump, restore, old, verify_lab
from teams_contract import OTHER
from traffic_http import sql

NAME = "X-Astering-Calendar-Pages"
HEADER = {NAME: "16"}
RANGE = {
    "from": "2026-12-24",
    "to": "2027-01-05",
    "timezone": "Asia/Shanghai",
    "project_id": 12,
    "done": "all",
}


def path(params=RANGE, **overrides):
    return "/tasks/calendar?" + urlencode({**params, **overrides})


def reference():
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        files = root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        with old(db, files) as base:
            api = login(base, True)
            first = api(path()).json()
            assert first == api(path(), headers=HEADER).json()
            baseline = [first]
            for page in range(2, first["total_pages"] + 1):
                baseline.append(api(path(page=page)).json())
            print(
                "PASS .81 ignored hint", len(baseline), "pages", first["total"], "tasks", flush=True
            )
            return baseline


def contract(web):
    baseline = reference()
    with app_copy("candidate", web) as (origin, db):
        api = login(origin + "/api")
        first = api(path()).json()
        # An absolute schema URL necessarily points to a different isolated origin.
        for data in baseline:
            assert urlsplit(data["$schema"]).path == urlsplit(first["$schema"]).path
            data["$schema"] = first["$schema"]
        assert first == baseline[0] and "following_pages" not in first
        for hint in ("0", "1", "-1", "17", "2,3", "abc", "999999999"):
            assert api(path(), headers={NAME: hint}).json() == first
        assert api(path(), None, 401, headers=HEADER).status_code == 401
        number = 1
        requests = 0
        while number <= len(baseline):
            result = api(path(page=number), headers=HEADER)
            assert "no-store" in result.headers["Cache-Control"]
            data = result.json()
            chunks = data.pop("following_pages")
            assert data == baseline[number - 1], ("primary", number)
            assert len(chunks) <= 15 and len(data["items"]) + sum(map(len, chunks)) <= 800
            for index, rows in enumerate(chunks, start=number):
                assert rows == baseline[index]["items"], ("adjacent", index + 1)
            number += 1 + len(chunks)
            requests += 1
        assert requests * 10 < len(baseline)
        assert not api(path(page=number + 1), headers=HEADER).json()["following_pages"]
        print(
            "PASS same rows and order, no-store",
            len(baseline),
            "pages in",
            requests,
            "requests",
            flush=True,
        )
        for tz, day, end in [
            ("America/New_York", "2024-03-10", "2024-03-11"),
            ("America/New_York", "2024-11-03", "2024-11-04"),
            ("Asia/Shanghai", "2024-02-28", "2024-03-02"),
        ]:
            url = path({"from": day, "to": end, "timezone": tz, "per_page": 17})
            exact = api(url).json()
            combined = api(url, headers=HEADER).json()
            assert combined.pop("following_pages") == []
            assert combined == exact
        pid = api.create("/projects", dict(title="Bounded calendar"))
        for index in range(6):
            api.create(
                f"/projects/{pid}/tasks",
                dict(title=f"Private {index}", due_date="2026-12-27T15:00:00Z"),
            )
        url = path(project_id=pid, per_page=2)
        assert [len(x) for x in api(url, headers=HEADER).json()["following_pages"]] == [2, 2]
        orphaned = api(url, OTHER, headers=HEADER).json()
        assert orphaned["total"] == 0 and not orphaned["items"] and not orphaned["following_pages"]
        # A rare oversized pre-migration title must not be a partial extra page.
        sql(db, f"UPDATE tasks SET title=repeat('a',280000) WHERE project_id={int(pid)}")
        big = api(url, headers=HEADER).json()
        assert len(big["items"]) == 2 and big["following_pages"] == []
        assert len(api(url + "&page=2", headers=HEADER).json()["items"]) == 2
        print("PASS ACL, malformed hints, DST, leap day, empty and oversized windows", flush=True)


def browser(args, lab):
    out = lab / args.evidence
    out.mkdir()
    builds = [args.before, args.after, args.after, args.before]
    rounds = [1] if args.profile else range(len(builds))
    for i in rounds:
        build = builds[i]
        with app_copy("candidate", preview_root(build)) as (origin, db):
            env = browser_env(lab, "chromium")
            env.update(
                LAB_ORIGIN=origin,
                LAB_DATABASE=db,
                APP_EVIDENCE=str(out),
                SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
                WINDOW_ROUND=str(i),
                WINDOW_BEFORE_BATCHED="1" if args.before_batched else "0",
                WINDOW_PROFILE="1" if args.profile else "0",
                WINDOW_FOCUS="1" if args.focus or args.profile else "0",
            )
            subprocess.run(
                ["node", "tests/calendar-window.mjs"],
                cwd=ROOT / "web",
                env=env,
                timeout=320,
                check=True,
            )
    print("PASS calendar runs completed", len(rounds), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("after")
    parser.add_argument("--before")
    parser.add_argument(
        "--before-batched",
        action="store_true",
        help="Expect both frontend builds to request 16 pages",
    )
    parser.add_argument(
        "--focus", action="store_true", help="Require visible cards after grouped reads"
    )
    parser.add_argument(
        "--profile", action="store_true", help="Profile one grouped read instead of timing ABBA"
    )
    parser.add_argument("--evidence")
    args = parser.parse_args()
    if args.before_batched and (not args.before or args.profile):
        parser.error("--before-batched requires a comparison via --before")
    verify_lab()
    if args.before or args.profile:
        assert args.evidence and re.fullmatch("calendar-window-[a-z0-9-]{1,36}", args.evidence)
        browser(args, Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True))
    else:
        assert not args.focus, "focus requires --before or --profile"
        contract(preview_root(args.after))


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    main()
