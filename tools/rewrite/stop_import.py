"""Stop real Rust while an accepted .81 archive import is ready to commit."""

import argparse
from functools import partial
from hashlib import file_digest, sha256
import io
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile

import requests

from import_contract import form, status
from restore import ROOT, candidate_binary, database, drive, dump, old, restore, verify_lab
from roundtrip import clients
from stop_live_work import elapsed_ms, interrupted, process, sigterm, wait_for
from tasks_contention import observe
from teams_contract import Side
from traffic_http import config, sql

PROVIDER = "vikunja-file"
ROUTE = "/migration/" + PROVIDER
PROJECT = "Stop import fixture project"
TASKS = ("Stop import fixture task A", "Stop import fixture task B")
EXPORTER = "stop_import_exporter"
OWNER = "reader"
OUTSIDER = "visitor"
LOCK = 71534
HOLD = 0.45
CASES = ("commit", "rollback")


def archive(db, files):
    originals = {title: (f"stop-import-{index}.png", drive["png"]() + index.encode())
                 for title, index in zip(TASKS, ("a", "b"))}
    with old(db, files) as base:
        auth = {"password": os.environ["LAB_LOGIN"]}
        with requests.Session() as session:
            session.trust_env = False
            registered = session.post(base + "/v2/register", timeout=10, json={
                "username": EXPORTER, "email": EXPORTER + "@example.test", "language": "en", **auth,
            })
            assert registered.status_code in (200, 201), (".81 isolated registration", registered.status_code)
        req, account = clients(base, (EXPORTER,))
        with account:
            # .81 creates an Inbox at registration. Reuse it to export just one project.
            pid = req("/user")["settings"]["default_project_id"]
            project = req(f"/projects/{pid}", {"title": PROJECT}, method="PUT")
            assert project["id"] == pid and project["title"] == PROJECT
            for title, (name, body) in originals.items():
                task = req(f"/projects/{project['id']}/tasks", {"title": title}, status=201)
                answer = account.post(f"{base}/v2/tasks/{task['id']}/attachments",
                                      files={"files": (name, body, "image/png")}, timeout=10)
                assert answer.status_code == 201, (".81 attachment upload", answer.status_code)
            assert req("/user/export") is None
            req("/user/export/request", auth)
            ready = wait_for(lambda: req("/user/export"), 18, ".81 archive was not published")
            answer = account.post(base + "/v2/user/export/download", json=auth, timeout=10)
            assert answer.status_code == 200 and len(answer.content) == ready["size"]
            data = answer.content

    with ZipFile(io.BytesIO(data)) as bundle:
        assert bundle.testzip() is None
        version = bundle.read("VERSION").decode().strip()
        assert re.fullmatch(r"v?2\.7\.1-aster\.81", version), version
        projects = json.loads(bundle.read("data.json"))
        assert [project["title"] for project in projects] == [PROJECT]
        tasks = {task["title"]: task["attachments"] for task in projects[0]["tasks"]}
        assert set(tasks) == set(originals)
        for title, (name, body) in originals.items():
            attachment, = tasks[title]
            assert attachment["file"]["name"] == name
            assert bundle.read(f"files/{attachment['file']['id']}") == body
        assert sum(name.startswith("files/") and not name.endswith("/")
                   for name in bundle.namelist()) == len(originals)
    return data, originals, version


def guard(db, uid, fail):
    # This completion UPDATE follows the project, task, and attachment writes.
    # Heartbeats and the worker's separate terminal error UPDATE bypass it.
    reject = "RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stop import fixture rollback';" if fail else ""
    sql(db, f"""CREATE FUNCTION stop_import_gate() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN
        PERFORM pg_advisory_xact_lock({LOCK}, {uid});
        {reject}
        RETURN NEW;
    END $$;
    CREATE TRIGGER stop_import_gate BEFORE UPDATE OF finished_at ON migration_status
    FOR EACH ROW WHEN (OLD.user_id = {uid} AND OLD.active_user_id = {uid}
      AND OLD.migrator_name = '{PROVIDER}' AND NEW.finished_at IS NOT NULL AND NEW.error_kind = '')
    EXECUTE FUNCTION stop_import_gate()""")


def storage(query, uid, files):
    statement = f"""
        SELECT json_build_object(
          'runs', ARRAY(SELECT json_build_object('id', id, 'active', active_user_id IS NOT NULL,
                                   'finished', finished_at IS NOT NULL, 'error', coalesce(error_kind, ''))
                        FROM migration_status WHERE user_id = {uid} ORDER BY id),
          'projects', ARRAY(SELECT json_build_object('id', id, 'owner', owner_id, 'title', title)
                            FROM projects WHERE title = '{PROJECT}' ORDER BY id),
          'tasks', ARRAY(SELECT json_build_object('id', id, 'project', project_id, 'title', title)
                         FROM tasks WHERE title IN ('{TASKS[0]}', '{TASKS[1]}') ORDER BY id),
          'attachments', ARRAY(SELECT json_build_object('id', a.id, 'task', a.task_id, 'file', a.file_id)
                               FROM task_attachments a JOIN tasks t ON t.id = a.task_id
                               WHERE t.title IN ('{TASKS[0]}', '{TASKS[1]}') ORDER BY a.id),
          'files', ARRAY(SELECT json_build_object('id', id, 'name', name, 'size', size, 'owner', created_by_id)
                         FROM files ORDER BY id))
    """
    rows = json.loads(query(" ".join(statement.split())))
    rows["disk"] = {str(path.relative_to(files)): sha256(path.read_bytes()).hexdigest()
                    for path in sorted(files.rglob("*")) if path.is_file()}
    return rows


def no_import(rows):
    return not any(rows[name] for name in ("projects", "tasks", "attachments", "files"))


def signed_in(site):
    _, owner, outsider = clients(site + "/api", (OWNER, OUTSIDER))
    with owner, outsider:
        headers = {OWNER: owner.headers["Authorization"], OUTSIDER: outsider.headers["Authorization"]}
    return partial(Side(site + "/api", headers, False), headers={"Origin": site})


def check_downloads(api, rows, uid, originals):
    project, = rows["projects"]
    assert project["owner"] == uid and project["title"] == PROJECT
    tasks = {row["id"]: row for row in rows["tasks"]}
    matches = {row["id"]: row for row in rows["files"]}
    assert {row["title"] for row in tasks.values()} == set(originals)
    assert len(tasks) == len(matches) == len(rows["attachments"]) == len(originals)
    assert {row["task"] for row in rows["attachments"]} == set(tasks)
    assert {row["file"] for row in rows["attachments"]} == set(matches)
    expected_disk = {}
    for row in rows["attachments"]:
        task = tasks[row["task"]]
        file = matches[row["file"]]
        name, body = originals[task["title"]]
        assert task["project"] == project["id"] and file["owner"] == uid
        assert file["name"] == name and file["size"] == len(body)
        path = f"/tasks/{task['id']}/attachments/{row['id']}"
        assert api(path, OWNER).content == body
        assert api(path, OUTSIDER, code=None).status_code in (403, 404)
        expected_disk[str(file["id"])] = sha256(body).hexdigest()
    assert rows["disk"] == expected_disk


def probe(db, files, binary, data, originals, mode, evidence):
    result = subprocess.run([binary, "migrate", "up"], env=config(db, files), timeout=30,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert result.returncode == 0, ("isolated migration", result.returncode)
    uid = int(sql(db, f"SELECT id FROM users WHERE username='{OWNER}'"))
    guard(db, uid, fail=mode == "rollback")
    with observe(db) as query:
        assert query("SELECT set_config('statement_timeout', '5s', false)") == "5s"
        before = storage(query, uid, files)
        assert not before["runs"] and not before["disk"] and no_import(before), before
        with process(db, files, binary) as (site, child, port):
            api = signed_in(site)
            holder = int(query(f"SELECT pg_backend_pid() FROM pg_advisory_lock({LOCK}, {uid})"))
            try:
                response = api(ROUTE + "/migrate", OWNER, files=form(data))
                assert response.json()["message"] == "Migration was started successfully."
                evidence["accepted_http"] = response.status_code
                waiting = ("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() "
                           "AND wait_event='advisory' AND query LIKE 'UPDATE migration_status SET finished_at=%' "
                           f"AND {holder}=ANY(pg_blocking_pids(pid)))")
                wait_for(lambda: query(waiting) == "t", 6, "accepted import did not reach completion barrier")
                held = storage(query, uid, files)
                evidence["held"] = held
                run, = held["runs"]
                assert run["active"] and not run["finished"] and no_import(held), held
                assert sorted(held["disk"].values()) == sorted(sha256(body).hexdigest()
                                                             for _, body in originals.values()), held
                since = sigterm(child, port)
                evidence["listener_closed_ms"] = elapsed_ms(since)
                time.sleep(HOLD)
                evidence["alive_while_held"] = child.poll() is None
            finally:
                assert query(f"SELECT pg_advisory_unlock({LOCK}, {uid})") == "t"
            evidence["released_ms"] = elapsed_ms(since)
            evidence["exit_code"] = child.wait(timeout=8)
            evidence["exit_observed_ms"] = elapsed_ms(since)
        # Both outcomes are visible using an independent connection with the tested PID gone.
        after = storage(query, uid, files)
        evidence["after_exit"] = after

        with process(db, files, binary) as (site, _, _):
            api = signed_in(site)
            observed = status(api, PROVIDER, OWNER)
            evidence["restart_status"] = {key: observed[key] for key in ("id", "finished_at", "error_kind")}
            assert observed["id"] == run["id"] and status(api, PROVIDER, OUTSIDER)["id"] == 0
            if after["projects"]:
                check_downloads(api, after, uid, originals)
                evidence["owner_downloads_checked"] = len(originals)
                evidence["foreign_downloads_denied"] = len(originals)
            time.sleep(HOLD)
            evidence["unchanged_after_restart"] = storage(query, uid, files) == after
            assert evidence["unchanged_after_restart"], "restart changed the existing import"

    assert evidence["exit_code"] == 0, evidence["exit_code"]
    actual, = after["runs"]
    expected = {"id": run["id"], "active": False, "finished": True,
                "error": "reported" if mode == "rollback" else ""}
    if mode == "rollback":
        assert no_import(after) and not after["disk"], "rollback retained tasks or attachment files"
    else:
        assert evidence.get("owner_downloads_checked") == len(originals), "completed work was missing after shutdown"
    assert actual == expected and evidence["alive_while_held"], ("import was not drained", actual, expected)
    assert observed["error_kind"] == expected["error"] and not observed["finished_at"].startswith("0001")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--case", action="append", choices=CASES)
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    output = args.evidence.resolve()
    assert output.is_relative_to(lab) and re.fullmatch(r"stop-import-[a-zA-Z0-9-]+", output.name)
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target") and binary.name == "astering"
    output.mkdir()
    with binary.open("rb") as source:
        (output / "profile.txt").write_text(f"{binary.parent.name} {file_digest(source, 'sha256').hexdigest()}\n")

    failed = []
    with TemporaryDirectory(dir=lab) as temp:
        root = Path(temp)
        source = root / "reference.dump"
        digest = dump("reference", source)
        source_files = root / "source-files"
        source_files.mkdir()
        with database("a") as db:
            restore(db, source, digest)
            data, originals, version = archive(db, source_files)
        fixture = {"version": version, "bytes": len(data), "sha256": sha256(data).hexdigest(),
                   "tasks": len(originals), "attachments": len(originals)}
        print("EXPORTED", json.dumps(fixture))
        (output / "archive.json").write_text(json.dumps(fixture, indent=2) + "\n")
        for index, mode in enumerate(args.case or CASES):
            files = root / f"import-files-{index}"
            files.mkdir()
            evidence = {}
            print("START", mode)
            try:
                with database("b") as db:
                    restore(db, source, digest)
                    probe(db, files, binary, data, originals, mode, evidence)
            except Exception as error:
                failed.append(mode)
                evidence["failure"] = type(error).__name__
                if isinstance(error, (AssertionError, TimeoutError)):
                    evidence["detail"] = str(error)
                else:
                    raise
            finally:
                (output / (mode + ".json")).write_text(json.dumps(evidence, indent=2) + "\n")
            print("FAIL" if mode in failed else "PASS", mode, json.dumps(evidence))
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
