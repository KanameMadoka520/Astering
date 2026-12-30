"""Verify the optional project terrain on an isolated candidate."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re

from browser_apps import app_copy
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, candidate_binary, verify_lab
from roundtrip import clients
from traffic_http import sql


def fixture(origin, db):
    sql(db, "UPDATE users SET language='en' WHERE username='editor'")
    request, owner, reader = clients(origin + "/api", ("reader", "editor"))
    with owner, reader:
        project = request("/projects", {"title": "Synthetic Breakwater Survey"}, status=201)
        route = f"/projects/{project['id']}"
        request(route + "/users", {"username": "editor", "permission": 0}, status=201)
        view = next(item for item in request(route)["views"] if item["view_kind"] == "kanban")
        view_path = f"{route}/views/{view['id']}"
        # An ordinary manual column can contain both open and completed cards
        # when there is no special destination for completed tasks.
        updated = request(
            view_path,
            [
                {"op": "test", "path": "/done_bucket_id", "value": view["done_bucket_id"]},
                {"op": "replace", "path": "/done_bucket_id", "value": 0},
            ],
            method="PATCH",
        )
        assert updated["done_bucket_id"] == 0

        buckets = view_path + "/buckets"
        lanes = sorted(request(buckets)["items"], key=lambda row: row["position"])
        assert len(lanes) == 3 and lanes[0]["id"] == view["default_bucket_id"]
        names = ("Intake Quay", "Review Causeway", "Closed Lock")
        for lane, title in zip(lanes, names, strict=True):
            request(
                f"{buckets}/{lane['id']}",
                {"title": title, "position": lane["position"]},
                method="PUT",
            )
            lane["title"] = title
        lanes.append(request(buckets, {
            "title": "Empty Beacon",
            "position": lanes[-1]["position"] + 65536,
        }, status=201))
        tasks = []
        for lane, total, every in zip(lanes, (37, 6, 4, 0), (4, 3, 1, 1), strict=True):
            for number in range(1, total + 1):
                prefix = "Marker" if number % 2 == 0 else "Sounding"
                tasks.append({
                    "title": f"{prefix} {lane['title']} {number:02}",
                    "bucket_id": lane["id"],
                    "done": number % every == 0,
                })
        stored = request(route + "/tasks/bulk", {"tasks": tasks}, status=201)["tasks"]
        assert len(stored) == len(tasks)
        readback = request(buckets, who=reader)["items"]
        assert [(row["id"], row["count"]) for row in readback] == [
            (lane["id"], total) for lane, total in zip(lanes, (37, 6, 4, 0), strict=True)
        ]
        return {
            "project": project,
            "view": view["id"],
            "lanes": [{"id": lane["id"], "title": lane["title"]} for lane in lanes],
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", help="frozen lab bundle name")
    parser.add_argument("evidence", help="fresh directory name under ASTERING_LAB_DIR")
    parser.add_argument("--width", type=int, action="append", choices=(320, 390, 1366))
    parser.add_argument("--layout", choices=("columns", "directory"), default="columns")
    args = parser.parse_args()
    if not re.fullmatch(r"board-project-section-[a-z0-9-]+", args.evidence):
        parser.error("use an unused evidence name beginning with board-project-section-")
    if args.width and len(set(args.width)) != len(args.width):
        parser.error("each width may be supplied once")
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    output = lab / args.evidence
    output.mkdir()
    binary = candidate_binary()
    widths = args.width or [1366, 390]
    evidence = {
        "profile": binary.parent.name,
        "bundle": args.bundle,
        "widths": widths,
        "layout": args.layout,
    }
    for key, path in (("app_sha256", binary), ("manifest_sha256", web / ".vite/manifest.json")):
        with path.open("rb") as stream:
            evidence[key] = file_digest(stream, "sha256").hexdigest()
    (output / "build.json").write_text(json.dumps(evidence, indent=2) + "\n")

    status = 1
    try:
        with app_copy("candidate", web) as (origin, db):
            payload = dict(
                base=origin,
                password=os.environ["LAB_LOGIN"],
                widths=widths,
                layout=args.layout,
                output=str(output),
                **fixture(origin, db),
            )
            status = browser_test(
                origin,
                "tests/board-project-section.mjs",
                cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                isolated=True,
                timeout=150,
                payload=json.dumps(payload),
            )
    finally:
        (output / "checks.exit").write_text(f"{status}\n")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
