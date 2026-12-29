"""Compare .81 and Rust SIGTERM during publication of an accepted export."""

import argparse
from contextlib import contextmanager, ExitStack
from hashlib import file_digest, sha256
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
from tempfile import TemporaryDirectory
import time
from uuid import uuid4
from zipfile import ZipFile

from restore import (ROOT, candidate_binary, compose, created, database, drive,
                     dump, lab, old, out, restore, verify_lab)
from roundtrip import clients
from stop_live_work import elapsed_ms, interrupted, process, sigterm, wait_for
from tasks_contention import observe
from traffic_http import config, sql

STATUS = "/user/export"
OWNER = "visitor"
OUTSIDER = "reader"
PROJECT = "Stop export fixture project"
INITIAL = "Stop export original task"
LATEST = "Stop export late task"
PAYLOADS = {title: (f"stop-export-{key}.png", drive["png"]() + key.encode())
            for title, key in ((INITIAL, "initial"), (LATEST, "latest"))}
LOCK = 71535
HOLD = 0.45
CASES = ("legacy-drained", "legacy-signalled", "rust-signalled")


class Exports:
    def __init__(self, base, stack):
        self.base = base
        self.get, self.owner, outsider = clients(base, (OWNER, OUTSIDER))
        stack.enter_context(self.owner)
        self.outsider = stack.enter_context(outsider)
        self.proof = {"password": os.environ["LAB_LOGIN"]}

    def request(self):
        reply = self.owner.post(self.base + "/v2" + STATUS + "/request", json=self.proof, timeout=10)
        assert reply.status_code == 200 and reply.json()["message"], reply.status_code
        return reply.status_code

    def status(self, who=None):
        return self.get(STATUS, who=who or self.owner)

    def recent(self, previous):
        status = self.status()
        return status if status and status["id"] != previous else None

    def download(self, who=None, expected=200):
        result = (who or self.owner).post(self.base + "/v2" + STATUS + "/download", json=self.proof, timeout=10)
        assert result.status_code == expected, ("archive download", result.status_code, expected)
        return result.content

    def task(self, pid, title):
        task = self.get(f"/projects/{pid}/tasks", {"title": title}, status=201)
        name, body = PAYLOADS[title]
        result = self.owner.post(f"{self.base}/v2/tasks/{task['id']}/attachments",
                                 files={"files": (name, body, "image/png")}, timeout=10)
        assert result.status_code == 201, ("source attachment", result.status_code)


def archive(body, expected):
    with ZipFile(io.BytesIO(body)) as bundle:
        assert bundle.testzip() is None
        version = bundle.read("VERSION").decode().strip()
        assert version
        projects = json.loads(bundle.read("data.json"))
        project, = [project for project in projects if project["title"] == PROJECT]
        tasks = {task["title"]: task["attachments"] for task in project["tasks"]}
        assert set(tasks) == set(expected), sorted(tasks)
        for title, rows in tasks.items():
            attachment, = rows
            name, original = PAYLOADS[title]
            assert attachment["file"]["name"] == name
            assert bundle.read(f"files/{attachment['file']['id']}") == original
    return {"version": version, "size": len(body), "sha256": sha256(body).hexdigest(),
            "tasks_and_attachments": len(expected)}


def seed(db, files):
    with old(db, files) as base, ExitStack() as stack:
        client = Exports(base, stack)
        pid = client.get("/user")["settings"]["default_project_id"]
        project = client.get(f"/projects/{pid}", {"title": PROJECT}, method="PUT")
        assert project["id"] == pid and project["title"] == PROJECT
        client.task(pid, INITIAL)
        assert client.status() is None
        client.request()
        prior = wait_for(lambda: client.recent(0), 16, "initial .81 archive not published")
        prior_id = prior["id"]
        prior_bytes = client.download()
        assert prior["size"] == len(prior_bytes)
        old_archive = archive(prior_bytes, (INITIAL,))
        assert old_archive["version"] == "v2.7.1-aster.81"
        # The previous archive cannot satisfy the later verification by accident.
        client.task(pid, LATEST)
        assert client.status()["id"] == prior_id
    return prior_id, old_archive


@contextmanager
def legacy(db, files):
    assert db in created
    for path in (files, *files.rglob("*")):
        os.chown(path, 1000, 1000)
    name = "astering3-lab-stop-export-" + uuid4().hex[:12]
    container = out(*compose, "run", "--pull", "never", "--no-deps", "--name", name, "-d",
                    "-v", str(files) + ":/rehearsal", "-e", "ASTERING_FILES_BASEPATH=/rehearsal",
                    "-e", "ASTERING_DATABASE_DATABASE=" + db, "baseline")
    assert re.fullmatch(r"[a-f0-9]{64}", container)
    try:
        label = out("docker", "inspect", "-f", '{{index .Config.Labels "com.docker.compose.project"}}', container)
        assert label == "astering3-lab"
        assert out("docker", "inspect", "-f", "{{.Config.Image}}", container) == "astering:v2.7.1-aster.81"
        base = f"http://{lab['address'](container)}:3456/api"
        lab["wait_for_service"](base)
        yield base, container
    finally:
        if running(container):
            out("docker", "stop", "-t", "12", container)
        out("docker", "rm", container)


def running(container):
    return out("docker", "inspect", "-f", "{{.State.Running}}", container) == "true"


def snapshot(query, uid, files):
    statement = f"""SELECT json_build_object(
        'export_file_id', (SELECT coalesce(export_file_id,0) FROM users WHERE id={uid}),
        'tasks', ARRAY(SELECT json_build_object('id',t.id,'title',t.title,'project',p.id,
                         'attachments',ARRAY(SELECT file_id FROM task_attachments WHERE task_id=t.id ORDER BY id))
                      FROM tasks t JOIN projects p ON p.id=t.project_id
                      WHERE p.owner_id={uid} AND p.title='{PROJECT}' ORDER BY t.id),
        'files', ARRAY(SELECT json_build_object('id',id,'name',name,'size',size,'mime',mime,
                                              'owner',created_by_id) FROM files ORDER BY id),
        'export_advisory_lock', EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND granted
          AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
          AND classid=0 AND objid=hashtext('export:'||{uid}::text)::oid AND objsubid=2))"""
    data = json.loads(query(" ".join(statement.split())))
    data["disk"] = {str(path.relative_to(files)): sha256(path.read_bytes()).hexdigest()
                    for path in sorted(files.rglob("*")) if path.is_file()}
    return data


def guard(db, uid):
    sql(db, f"""CREATE FUNCTION stop_export_gate() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN PERFORM pg_advisory_xact_lock({LOCK}, {uid}); RETURN NEW; END $$;
    CREATE TRIGGER stop_export_gate BEFORE UPDATE OF export_file_id ON users
    FOR EACH ROW WHEN (OLD.id={uid} AND NEW.export_file_id>0
                       AND OLD.export_file_id IS DISTINCT FROM NEW.export_file_id)
    EXECUTE FUNCTION stop_export_gate()""")


def stopped_legacy(container):
    since = time.monotonic()
    out("docker", "kill", "--signal", "TERM", container)
    return since


def await_legacy(container):
    wait_for(lambda: not running(container), 12, ".81 did not stop")
    return int(out("docker", "inspect", "-f", "{{.State.ExitCode}}", container))


@contextmanager
def backend(db, files, binary, rust):
    if rust:
        with process(db, files, binary) as (site, child, port):
            yield (site + "/api", lambda: sigterm(child, port), lambda: child.poll() is None,
                   lambda: child.wait(timeout=10))
    else:
        with legacy(db, files) as (base, container):
            yield (base, lambda: stopped_legacy(container), lambda: running(container),
                   lambda: await_legacy(container))


def inspect_export(client, before, prior, uid, query, files):
    status = client.status()
    assert status and status["id"] == before["export_file_id"]
    observed = archive(client.download(), (INITIAL,) if status["id"] == prior else (INITIAL, LATEST))
    assert status["size"] == observed["size"]
    assert client.status(client.outsider) is None
    client.download(client.outsider, expected=404)
    time.sleep(HOLD)
    assert snapshot(query, uid, files) == before, "restart changed the archive or local files"
    return {"id": status["id"], **observed}


def exercise(db, files, binary, prior, mode, evidence):
    rust = mode == "rust-signalled"
    wait_first = mode == "legacy-drained"
    if rust:
        result = subprocess.run([binary, "migrate", "up"], env=config(db, files), timeout=30,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        assert result.returncode == 0, ("isolated migration", result.returncode)
    uid = int(sql(db, f"SELECT id FROM users WHERE username='{OWNER}'"))
    guard(db, uid)
    with observe(db) as query:
        assert query("SELECT set_config('statement_timeout', '5s', false)") == "5s"
        before = snapshot(query, uid, files)
        assert before["export_file_id"] == prior and not before["export_advisory_lock"]
        same_originals = {str(row["id"]) for row in before["files"] if row["mime"] != "application/zip"}
        assert len(same_originals) == 2
        assert {task["title"] for task in before["tasks"]} == set(PAYLOADS)
        assert {str(file_id) for task in before["tasks"] for file_id in task["attachments"]} == same_originals
        with backend(db, files, binary, rust) as (base, stop, alive, finished), ExitStack() as stack:
            client = Exports(base, stack)
            evidence["prior_download_sha256"] = sha256(client.download()).hexdigest()
            assert evidence["prior_download_sha256"] == before["disk"][str(prior)]
            holder = int(query(f"SELECT pg_backend_pid() FROM pg_advisory_lock({LOCK}, {uid})"))
            try:
                evidence["accepted_http"] = client.request()
                waiter = ("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() "
                          "AND wait_event='advisory' AND lower(query) LIKE '%update%users%export_file_id%' "
                          f"AND pid<>pg_backend_pid() AND {holder}=ANY(pg_blocking_pids(pid)))")
                wait_for(lambda: query(waiter) == "t", 8, "accepted export did not reach publication")
                held = snapshot(query, uid, files)
                assert held["export_file_id"] == prior and held["files"] == before["files"]
                assert held["export_advisory_lock"] == rust
                (draft,) = set(held["disk"]) - set(before["disk"])
                evidence["held"] = {"visible_archive": held["export_file_id"], "new_blob": draft,
                                    "export_advisory_lock": held["export_advisory_lock"]}
                evidence["held"]["download"] = archive((files / draft).read_bytes(), (INITIAL, LATEST))
                status = client.status()
                assert status and status["id"] == prior
                # Rust's password-confirmed download takes a user row lock,
                # which would contend with the paused publication transaction.
                if not rust:
                    evidence["held"]["visible_download_sha256"] = sha256(client.download()).hexdigest()
                    assert evidence["held"]["visible_download_sha256"] == before["disk"][str(prior)]
                assert query(waiter) == "t", "publication barrier ended before the stop decision"
                if not wait_first:
                    since = stop()
                    time.sleep(HOLD)
                    evidence["alive_while_held"] = alive()
            finally:
                assert query(f"SELECT pg_advisory_unlock({LOCK}, {uid})") == "t"

            if wait_first:
                # Operator can only prove a known request completed once its new archive is readable.
                ready = wait_for(lambda: client.recent(prior), 8, ".81 export not published after release")
                verified = archive(client.download(), (INITIAL, LATEST))
                assert ready["size"] == verified["size"]
                wait_for(lambda: not (files / str(prior)).exists(), 5, ".81 did not remove the prior archive")
                evidence["verified_before_stop"] = {"id": ready["id"], **verified}
                since = stop()
            else:
                evidence["released_ms"] = elapsed_ms(since)
            evidence["exit_code"] = finished()
            evidence["exit_observed_ms"] = elapsed_ms(since)

        after = snapshot(query, uid, files)
        evidence["after_exit"] = after
        evidence["new_unreferenced_blobs"] = sorted(set(after["disk"]) - set(before["disk"])
                                                    - {str(row["id"]) for row in after["files"]})
        with backend(db, files, binary, rust) as (base, *_), ExitStack() as stack:
            client = Exports(base, stack)
            evidence["restart"] = inspect_export(client, after, prior, uid, query, files)

    assert evidence["exit_code"] == 0
    assert after["tasks"] == before["tasks"], "stop changed an original task or attachment reference"
    assert all(after["disk"][key] == before["disk"][key] for key in same_originals)
    assert after["export_file_id"] != prior, "acknowledged export missing; restart still returned the prior ZIP"
    assert after["export_file_id"] == int(draft) and str(prior) not in after["disk"]
    assert not evidence["new_unreferenced_blobs"] and not after["export_advisory_lock"]
    assert len(after["files"]) == len(before["files"])
    assert wait_first or evidence["alive_while_held"], "service stopped before publishing the archive"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--case", action="append", choices=CASES)
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    directory = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = args.evidence.resolve()
    assert evidence.is_relative_to(directory) and re.fullmatch(r"stop-export-[a-zA-Z0-9-]+", evidence.name)
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target") and binary.name == "astering"
    evidence.mkdir()
    with binary.open("rb") as source:
        (evidence / "profile.txt").write_text(f"{binary.parent.name} {file_digest(source, 'sha256').hexdigest()}\n")
    (evidence / "legacy-image.txt").write_text(out("docker", "image", "inspect", "-f", "{{.Id}}", "astering:v2.7.1-aster.81") + "\n")
    failed = []
    with TemporaryDirectory(dir=directory) as work:
        root = Path(work)
        reference = root / "reference.dump"
        fixture = root / "fixture.dump"
        files = root / "source-files"
        files.mkdir()
        with database("a") as db:
            restore(db, reference, dump("reference", reference))
            prior, old_archive = seed(db, files)
            digest = dump(db, fixture)
        (evidence / "fixture.json").write_text(json.dumps({"prior": prior, "archive": old_archive}, indent=2) + "\n")
        for index, mode in enumerate(args.case or CASES):
            copies = root / f"export-files-{index}"
            shutil.copytree(files, copies)
            record = {}
            print("START", mode)
            try:
                with database("b") as db:
                    restore(db, fixture, digest)
                    exercise(db, copies, binary, prior, mode, record)
            except Exception as error:
                failed.append(mode)
                record["failure"] = type(error).__name__
                if isinstance(error, (AssertionError, TimeoutError)):
                    record["detail"] = str(error)
                else:
                    raise
            finally:
                (evidence / (mode + ".json")).write_text(json.dumps(record, indent=2) + "\n")
                (evidence / (mode + ".exit")).write_text("1\n" if mode in failed else "0\n")
            print("FAIL" if mode in failed else "PASS", mode, json.dumps(record))
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
