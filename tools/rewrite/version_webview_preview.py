"""Exercise the full restore diff on a disposable Rust site and an Android-UA browser."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from restore import candidate_binary, database, verify_lab
from traffic_http import candidate


def main(args):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    assert bundle != lab and bundle.is_relative_to(lab)
    binary = candidate_binary()
    assert binary.resolve(strict=True) == binary
    with binary.open("rb") as source:
        digest = sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    assert digest.hexdigest() == args.app_sha256
    manifest = sha256((bundle / ".vite/manifest.json").read_bytes()).hexdigest()
    env = browser_env(lab, "chromium")
    with TemporaryDirectory(prefix="version-webview-", dir=lab) as temp, database("a") as db:
        files = Path(temp) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        user = dict(signup(), language="en")
        with candidate(
            db,
            files,
            WEB_ROOT=str(bundle),
            SERVICE_ENABLEREGISTRATION="true",
            MAILER_ENABLED="false",
            WEBHOOKS_ENABLED="false",
            JOBS_AUTOMATIONS="0",
            JOBS_MAIL="0",
        ) as origin:
            base = origin + "/api"
            call(base, "/register", 201, data=user)
            signed_in = call(
                base, "/login", data={"username": user["username"], "password": user["password"]}
            )
            token = signed_in["token"]
            call(
                base,
                "/ai/settings",
                token=token,
                data={
                    "assistant": "fixture",
                    "connections": [
                        {
                            "id": "fixture",
                            "name": "Private fixture",
                            "kind": "chat",
                            "protocol": "openai-chat",
                            "base_url": "https://127.0.0.1:1/v1",
                            "model": "fixture",
                            "input_types": ["text"],
                        }
                    ],
                },
            )
            project = call(
                base, "/projects", 201, token=token, data={"title": "Private release fixture"}
            )
            root = f"/projects/{project['id']}"
            task = call(
                base, root + "/tasks", 201, token=token, data={"title": "Saved reference task"}
            )
            snap = call(
                base,
                root + "/versions",
                200,
                token=token,
                data={"name": "Private snapshot for comparison", "request_id": str(uuid4())},
            )
            call(
                base,
                f"/tasks/{task['id']}",
                token=token,
                method="PUT",
                data={"title": "Current reference task"},
            )
            call(
                base,
                root + "/tasks/bulk",
                201,
                token=token,
                data={
                    "tasks": [{"title": f"Current additional task {i:02}"} for i in range(1, 53)]
                },
            )
            preview = call(base, f"{root}/versions/{snap['id']}/preview?per_page=50", token=token)
            pages = preview["changes"]["total_pages"]
            assert 2 <= pages <= 8
            task_page = None
            for number in range(1, pages + 1):
                change = (
                    preview["changes"]
                    if number == 1
                    else call(
                        base,
                        f"{root}/versions/{snap['id']}/preview?per_page=50&page={number}",
                        token=token,
                    )["changes"]
                )
                if any(
                    row["kind"] == "task" and row["entity_id"] == str(task["id"])
                    for row in change["items"]
                ):
                    task_page = number
                    break
            assert task_page is not None
            chat = call(
                base,
                "/ai/conversations",
                201,
                token=token,
                data={"title": "Review the private snapshot"},
            )
            operation = dict(
                id=str(uuid4()),
                tool="restore_project_version",
                status="prepared",
                units=1,
                project_ids=[project["id"]],
                arguments=json.dumps(
                    {
                        "project_id": project["id"],
                        "version_id": snap["id"],
                        "plan_hash": preview["plan_hash"],
                        "expected_current_hash": preview["current_hash"],
                    }
                ),
                before=json.dumps(
                    [
                        {
                            "project_id": project["id"],
                            "title": project["title"],
                            "version_id": snap["id"],
                            "target_sequence": snap["sequence"],
                            "version_name": snap["name"],
                            "summary": preview["summary"],
                            "preserved": preview["preserved"],
                        }
                    ]
                ),
            )
            chat["turns"] = [
                dict(
                    id=str(uuid4()),
                    status="awaiting_approval",
                    started="2026-12-29T11:00:00Z",
                    prompt="Check the saved state",
                    result=dict(model="fixture", pending=operation),
                )
            ]
            print(
                json.dumps(
                    dict(
                        profile=args.profile,
                        expected=args.expected,
                        width=args.width,
                        manifest=manifest,
                        app_sha256=digest.hexdigest(),
                    )
                ),
                flush=True,
            )
            data = dict(
                base=origin,
                user=user,
                chat=chat,
                project=project["id"],
                version=snap["id"],
                task=task["id"],
                profile=args.profile,
                expected=args.expected,
                width=args.width,
                fail_read=args.fail_read,
                pages=pages,
                task_page=task_page,
                second_rows=min(50, preview["changes"]["total"] - 50),
            )
            return browser_test(
                origin,
                "tests/version-webview-preview.mjs",
                cwd=Path(__file__).resolve().parents[2] / "web",
                env=env,
                isolated=True,
                timeout=100,
                payload=json.dumps(data),
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument(
        "--app-sha256", required=True, help="Expected digest of the local test server"
    )
    parser.add_argument("--profile", choices=("webview", "chrome"), required=True)
    parser.add_argument("--expected", choices=("baseline", "candidate"), required=True)
    parser.add_argument("--width", type=int, choices=(320, 390, 1366), default=390)
    parser.add_argument("--fail-read", action="store_true")
    raise SystemExit(main(parser.parse_args()))
