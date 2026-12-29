"""Launch one isolated UI scenario against a disposable lab database and files."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen

from browser_env import browser_env
from browser_loopback import browser_test
from restore import ROOT, candidate_binary, database, dump, new, psql, restore, session, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cases = (
        "editor", "position", "filters", "sidebar", "move", "views", "rail",
        "comments", "dates", "properties", "sorting", "columns", "assignees",
        "batch", "relations", "hierarchy", "schedule", "privacy", "projection", "versions", "history",
        "announcement", "routine", "preferred", "description", "upload", "detail", "timeline",
        "routine-history", "quick-safety", "quick-mixed", "filter-favorites", "workspace-parity",
    )
    parser.add_argument("case", nargs="?", default="editor",
                        choices=[c for c in cases if (ROOT / f"web/tests/ui-parity-{c}.mjs").is_file()])
    parser.add_argument("--probe", action="store_true", help="Collect pre-fix observations only")
    parser.add_argument("--isolated", action="store_true", help="Use a private Linux loopback network")
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    out = Path(os.environ["UI_EVIDENCE"]).resolve()
    assert web.is_relative_to(lab) and out.is_relative_to(lab)
    out.mkdir(mode=0o700, exist_ok=False)
    print("Rust", sha256(candidate_binary().read_bytes()).hexdigest())
    print("Web", sha256((web / ".vite/manifest.json").read_bytes()).hexdigest())
    with TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        files = root / "files"
        files.mkdir()
        if args.case == "detail":
            from notebook import browser_backend
            installed = sp.check_output([
                *psql, db, "-c", "SELECT to_regprocedure('astering_realtime_signal()') IS NOT NULL"
            ], text=True).strip()
            if installed == "f":
                migration = ROOT / "server/migrations/0004_realtime.up.sql"
                sp.run([*psql, db, "--single-transaction", "-f", "-"],
                       input=migration.read_text(), text=True, check=True)
            service = browser_backend(db, files, web)
        else:
            service = new(db, files, web_root=web,
                          enable_registration=args.case in ("quick-safety", "workspace-parity"))
        with service as address:
            api = address.removesuffix("/api") + "/api"
            writer = session(api, "mapper")
            reader = session(api, "visitor")
            pid = writer("/projects", body={"title": "North ridge"}, code=201).json()["id"]
            project = f"/projects/{pid}"
            assert reader(project, code=None).status_code in (403, 404)
            writer(project + "/users", body={"username": "visitor", "permission": 0}, code=201)
            assert reader(project).json()["max_permission"] == 0
            fresh = {"quick-safety": ("quick-observer",),
                     "workspace-parity": ("workspace-owner", "workspace-viewer")}.get(args.case, ())
            for name in fresh:
                register = Request(api + "/v2/register", data=json.dumps({
                    "username": name, "password": os.environ["LAB_LOGIN"],
                    "language": "zh-CN", "email": name + "@example.test",
                }).encode(), headers={"Content-Type": "application/json"})
                with urlopen(register, timeout=10) as response:
                    assert response.status == 201
                if name == "workspace-owner":
                    continue
                sp.run([*psql, db, "--single-transaction", "-v", "account=" + name, "-f", "-"], input="""
                    UPDATE projects SET is_archived = true WHERE id = (
                        SELECT default_project_id FROM users WHERE username = :'account'
                    ) AND owner_id = (SELECT id FROM users WHERE username = :'account');
                    UPDATE users SET default_project_id = 0 WHERE username = :'account';
                """, text=True, check=True)
            params = dict(base=api.removesuffix("/api"), project=pid, folder=str(out),
                          password=os.environ["LAB_LOGIN"], probe=args.probe)
            if args.case == "routine":
                task = int(writer(project + "/tasks", body={"title": "Daily field notes"}, code=201).json()["id"])
                path = f"/tasks/{task}/routine"
                writer(path, method="PUT", body={"enabled": True, "timezone": "UTC", "revision": 0})
                sp.run([*psql, db, "-c",
                        "INSERT INTO task_routine_checkins (task_id,local_date,timezone,completed_at,completed_by_id) "
                        f"SELECT {task}, (now() AT TIME ZONE 'UTC')::date - 1, 'UTC', "
                        "now() AT TIME ZONE 'UTC' - INTERVAL '1 day', id FROM users WHERE username='mapper'"],
                       check=True)
                params["previousRoutineTask"] = task
            if args.case == "history":
                # Import the two kinds of historical records outside HTTP write semantics.
                sp.run([*psql, db, "-c",
                        "INSERT INTO project_lifecycle_events (project_id,kind,occurred_at) VALUES "
                        f"({int(pid)},'archived',NULL),"
                        f"({int(pid)},'completed',TIMESTAMP '2030-12-31 17:00:00')"], check=True)
            if args.case == "schedule":
                for key, body, fields in [
                    ("legacyTask", {"title": "Imported empty dates"}, ("start_date", "end_date", "due_date")),
                    ("legacyPartialTask", {"title": "Imported deadline only", "due_date": "2030-02-02T03:00:00Z"},
                     ("start_date",)),
                ]:
                    task_id = int(writer(project + "/tasks", body=body, code=201).json()["id"])
                    assert task_id > 0
                    dates = ",".join(f"{field}=TIMESTAMP '0001-01-01'" for field in fields)
                    updated = sp.check_output([*psql, db, "-c",
                                               f"UPDATE tasks SET {dates} WHERE id={task_id} RETURNING id"], text=True)
                    assert int(updated.strip()) == task_id
                    params[key] = task_id
            env = browser_env(lab, os.environ.get("ENGINE", "chromium"))
            if "BROWSER_PATH" in os.environ:
                env["BROWSER_PATH"] = os.environ["BROWSER_PATH"]
            return browser_test(params["base"], f"tests/ui-parity-{args.case}.mjs",
                                cwd=ROOT / "web", env=env, isolated=args.isolated,
                                timeout=420, payload=json.dumps(params))


if __name__ == "__main__":
    raise SystemExit(main())
