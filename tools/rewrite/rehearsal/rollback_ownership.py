"""Rehearse release migration, .81 ownership changes, then a second Rust upgrade."""

import argparse
from contextlib import ExitStack
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from audit_http import audit, cli
from restore import (ROOT, candidate_binary, compose, created, database, drive, dump, lab, new,
                     old, out, psql, restore, session, transfer, verify_lab)
from stop_live_work import interrupted
from rollback import upgrade

REVISION = 11
MEMBER = "visitor"
OWNER = "mapper"
TAG = "rollback-ownership"
CLOCK = {"start_time": "2026-03-08T01:30:00-05:00", "end_time": "2026-03-08T03:30:00-04:00"}


def versioned(db, files):
    status = cli(db, files, "status").decode().strip()
    assert status == f"base=.81 revisions={REVISION}/{REVISION} action=status", status
    return status


def result(client, route, evidence, status, *, method=None, body=None, forbidden=(), **headers):
    reply = client(route, code=None, method=method, body=body, **headers)
    evidence[f"{method or ('POST' if body is not None else 'GET')} {route}"] = reply.status_code
    assert reply.status_code == status, (route, method, reply.status_code, status)
    assert all(secret not in reply.content for secret in forbidden), ("leaked data after access loss", route)
    return reply


def project(client, kind):
    title = f"{TAG}-{kind}"
    project_id = client("/projects", body={"title": title}, code=201).json()["id"]
    prefix = f"/projects/{project_id}"
    task = client(prefix + "/tasks", body={"title": title}, code=201).json()["id"]
    return {"project": project_id, "prefix": prefix, "task": task, "title": title}


def populate(project, owner, reporter):
    payload = drive["png"]() + project["title"].encode()
    task = project["task"]
    attachment, = owner(f"/tasks/{task}/attachments", code=201,
                        files={"files": ("private.png", payload, "image/png")}).json()["success"]
    fid = attachment["file"]["id"]
    title = project["title"]
    version = owner(project["prefix"] + "/versions",
                    body={"name": title, "request_id": str(uuid4())}).json()["id"]
    entry = reporter("/time-entries", code=201, body=CLOCK | {"task_id": task, "comment": title}).json()
    return project | {"file": fid, "version": version, "clock": entry["id"], "entry": entry, "payload": payload}


def paths(row):
    history = f"{row['prefix']}/versions/{row['version']}"
    return (history, f"{history}/files/{row['file']}", f"/time-entries/{row['clock']}")


def current(client, row, phase, *, tracking=True):
    history, media, clock = paths(row)
    metadata = result(client, history, phase, 200).json()
    assert metadata["id"] == row["version"] and metadata["name"] == row["title"]
    saved = result(client, media, phase, 200)
    assert saved.content == row["payload"]
    etags = {"media": saved.headers["ETag"]}
    if tracking:
        time = result(client, clock, phase, 200)
        actual = time.json()
        for field in ("id", "task_id", "user_id", "start_time", "end_time", "comment"):
            assert actual[field] == row["entry"][field], field
        etags["clock"] = time.headers["ETag"]
    return etags


def snapshot(db, tree, row):
    pid, tid, vid, fid, cid = (row[key] for key in ("project", "task", "version", "file", "clock"))
    assert db in created and all(type(value) is int and value > 0 for value in (pid, tid, vid, fid, cid))
    data = json.loads(out(*psql, db, "-c", f"""SELECT json_build_object(
       'project', (SELECT count(*) FROM projects WHERE id={pid}),
       'task', (SELECT count(*) FROM tasks WHERE id={tid}),
       'grants', ARRAY(SELECT user_id FROM users_projects WHERE project_id={pid} ORDER BY user_id),
       'checkpoint', (SELECT to_json(v) FROM project_versions v WHERE id={vid} AND project_id={pid}),
       'entities', ARRAY(SELECT to_json(e) FROM project_version_entities e WHERE version_id={vid}
                          ORDER BY kind,entity_id),
       'objects', ARRAY(SELECT to_json(o) FROM project_version_objects o WHERE project_id={pid} ORDER BY id),
       'task_refs', (SELECT count(*) FROM project_version_task_refs WHERE project_id={pid} AND task_id={tid}),
       'file_refs', (SELECT count(*) FROM project_version_file_refs WHERE project_id={pid} AND file_id={fid}),
       'file', (SELECT count(*) FROM files WHERE id={fid}),
       'drive', (SELECT count(*) FROM drive_files WHERE file_id={fid}),
       'clock', (SELECT to_json(e) FROM time_entries e WHERE id={cid}))"""))
    original = tree / str(fid)
    data["disk_sha256"] = sha256(original.read_bytes()).hexdigest() if original.is_file() else None
    for key in ("checkpoint", "entities", "objects", "clock"):
        value = data[key]
        data[key] = sha256(json.dumps(value, sort_keys=True).encode()).hexdigest() if value else None
    return data


def blocked_member(client, row, etags, phase, *, tracking):
    history, media, clock = paths(row)
    hidden = (row["title"].encode(), row["payload"])
    result(client, row["prefix"], phase, 403, forbidden=hidden)
    result(client, history, phase, 403, forbidden=hidden)
    result(client, media, phase, 403, forbidden=hidden, **{"If-None-Match": etags["media"]})
    if tracking:
        result(client, clock, phase, 403, forbidden=hidden, **{"If-None-Match": etags["clock"]})
        result(client, clock, phase, 403, method="DELETE", forbidden=hidden,
               **{"If-Match": etags["clock"]})
        path = row["prefix"] + "/time-entries"
        assert result(client, path, phase, 200, forbidden=hidden).json()["items"] == []


def legacy_delete(db, files, account, image):
    uid, login, _, _ = account
    assert db in created and type(uid) is int and uid > 0
    username = login["username"]
    assert re.fullmatch(r"acl-[0-9a-f]{14}", username)
    profile = out(*psql, db, "-c", f"SELECT username,is_admin FROM users WHERE id={uid}")
    assert profile == f"{username}|f"
    assert files.is_absolute() and not files.is_symlink()
    assert out("docker", "image", "inspect", "-f", "{{.Id}}", "astering:v2.7.1-aster.81") == image
    name = "astering3-lab-rollback-ownership-" + uuid4().hex[:12]
    command = [*compose, "run", "--rm", "--pull", "never", "--no-deps", "-T",
               "--name", name, "-v", str(files) + ":/rehearsal",
               "-e", "ASTERING_FILES_BASEPATH=/rehearsal", "-e", "ASTERING_DATABASE_DATABASE=" + db,
               "baseline", "user", "delete", str(uid), "--now"]
    try:
        process = subprocess.run(command, input="YES, I CONFIRM\n", text=True,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    except subprocess.TimeoutExpired:
        verify = subprocess.run(["docker", "inspect", "-f",
                                 '{{index .Config.Labels "com.docker.compose.project"}}', name],
                                capture_output=True, timeout=5, text=True)
        if verify.returncode == 0:
            assert verify.stdout.strip() == "astering3-lab"
            out("docker", "rm", "-f", name)
        raise RuntimeError("pinned .81 CLI did not finish in the test window") from None
    assert process.returncode == 0 and "User deleted successfully." in process.stdout, (
        "pinned .81 CLI did not confirm account deletion", process.returncode)
    assert out(*psql, db, "-c", f"SELECT count(*) FROM users WHERE id={uid}") == "0"
    assert out(*psql, db, "-c", f"SELECT count(*) FROM sessions WHERE user_id={uid}") == "0"
    return process.returncode


def exercise(work, proof):
    with ExitStack() as stack:
        a, b, c = (stack.enter_context(database(k)) for k in "abc")
        fa, fb, fc = [work / k for k in "abc"]
        fa.mkdir()
        original = work / "reference.dump"
        restore(a, original, dump("reference", original))
        proof["legacy_image"] = out("docker", "image", "inspect", "-f", "{{.Id}}", "astering:v2.7.1-aster.81")
        assert re.fullmatch(r"sha256:[a-f0-9]{64}", proof["legacy_image"])
        with old(a, fa) as base:
            owner = session(base, OWNER)
            member = session(base, MEMBER)
            outsider = drive["acl"]["register"](base)
            own_discard = drive["client"](base, outsider[2])
            keep, discard = project(owner, "retain"), project(own_discard, "retire")
            owner(keep["prefix"] + "/users", code=201, body={"username": MEMBER, "permission": 0})
            assert member(keep["prefix"]).json()["max_permission"] == 0
            assert own_discard(discard["prefix"]).json()["max_permission"] == 2
        transfer(a, fa, b, fb, work / "from-legacy.dump")
        upgrade(b, fb)
        proof["first_upgrade"] = versioned(b, fb)
        with new(b, fb) as base:
            owner = session(base, OWNER)
            member_token = lab["call"](base, "/v2/login",
                                       data={"username": MEMBER, "password": os.environ["LAB_LOGIN"]}).json()["token"]
            member = drive["client"](base, member_token)
            own_discard = drive["client"](base, outsider[2])
            keep, discard = populate(keep, owner, member), populate(discard, own_discard, own_discard)
            proof["rust_positive"] = {}
            etags = current(member, keep, proof["rust_positive"])
            result(member, paths(keep)[1], proof["cache_positive"], 304,
                   **{"If-None-Match": etags["media"]})
            result(member, paths(keep)[2], proof["cache_positive"], 304,
                   **{"If-None-Match": etags["clock"]})
            current(own_discard, discard, proof["rust_positive"])
            assert member("/user").json()["id"] == keep["entry"]["user_id"]
            assert outsider[0] == discard["entry"]["user_id"]
        records = [keep, discard]
        initial = [snapshot(b, fb, row) for row in records]
        proof["before_rollback"] = initial
        for state in initial:
            assert state["project"] == state["task"] == state["task_refs"] == state["file_refs"] == 1
            assert state["file"] == 1 and state["disk_sha256"]
            assert all(state[field] for field in ("checkpoint", "objects", "entities", "clock"))
        assert len(initial[0]["grants"]) == 1 and initial[1]["grants"] == []
        latest = audit(b, fb)
        transfer(b, fb, c, fc, work / "with-rust-writes.dump")
        assert audit(c, fc) == latest
        cli(c, fc, "rollback-additions")
        proof["rollback"] = cli(c, fc, "status").decode().strip()
        assert proof["rollback"] == f"base=.81 revisions=0/{REVISION} action=status"
        assert audit(c, fc) == latest | {"applied": 0}
        assert [snapshot(c, fc, row) for row in records] == initial

        with old(c, fc) as base:
            owner, member = session(base, OWNER), drive["client"](base, member_token)
            own_discard = drive["client"](base, outsider[2])
            old_etags = current(member, keep, proof["legacy_positive"], tracking=False)
            result(member, paths(keep)[1], proof["legacy_cache_positive"], 304,
                   **{"If-None-Match": old_etags["media"]})
            current(own_discard, discard, proof["legacy_positive"], tracking=False)
            result(member, paths(keep)[2], proof["legacy_positive"], 404)
            result(own_discard, paths(discard)[2], proof["legacy_positive"], 404)
            result(owner, keep["prefix"] + "/users/" + MEMBER, proof["legacy_changes"], 204, method="DELETE")
            blocked_member(member, keep, old_etags, proof["legacy_changes"], tracking=False)
            assert member("/user").json()["id"] == keep["entry"]["user_id"]
            written = result(owner, keep["prefix"] + "/tasks", proof["legacy_changes"], 201,
                             body={"title": "Legacy write after revocation"}).json()
        proof["legacy_cli_delete_exit"] = legacy_delete(c, fc, outsider, proof["legacy_image"])
        with old(c, fc) as base:
            retired = drive["client"](base, outsider[2])
            result(retired, "/user", proof["legacy_deleted"], 401)
            lab["call"](base, "/v2/user/token/refresh", cookie=outsider[3], data={}, code=401)
            proof["legacy_deleted"]["retired_refresh"] = 401
            current(session(base, OWNER), keep, proof["legacy_deleted"], tracking=False)

        after = [snapshot(c, fc, row) for row in records]
        proof["after_legacy"] = after
        assert after[0] == initial[0] | {"grants": []}, "old revoke changed surviving history, work or original"
        retired_expect = {"project": 0, "task": 0, "grants": [], "checkpoint": None, "entities": None,
                          "objects": None, "task_refs": 0, "file_refs": 0, "file": 0, "drive": 0,
                          "disk_sha256": None, "clock": initial[1]["clock"]}
        assert after[1] == retired_expect, "legacy deletion did not implement project/history and time retention"
        # Audit records and files again while stopped, then verify the 11-extension CLI.
        upgrade(c, fc)
        proof["second_upgrade"] = versioned(c, fc)
        assert [snapshot(c, fc, row) for row in records] == after
        with new(c, fc) as base:
            owner, member = session(base, OWNER), drive["client"](base, member_token)
            retired = drive["client"](base, outsider[2])
            result(retired, "/user", proof["rust_deleted"], 401)
            lab["call"](base, "/v2/user/token/refresh", cookie=outsider[3], data={}, code=401)
            proof["rust_deleted"]["retired_refresh"] = 401
            blocked_member(member, keep, etags, proof["rust_revoked"], tracking=True)
            assert result(member, "/user", proof["rust_revoked"], 200).json()["id"] == keep["entry"]["user_id"]
            current(owner, keep, proof["rust_owner"], tracking=True)
            result(owner, paths(keep)[2], proof["rust_owner"], 403, method="DELETE")
            assert owner(f"/tasks/{written['id']}").json()["title"] == "Legacy write after revocation"
            for path, code in zip(paths(discard), (403, 403, 404), strict=True):
                result(owner, path, proof["rust_deleted"], code,
                       forbidden=(discard["payload"], discard["title"].encode()))
            collection = result(owner, "/time-entries?q=" + discard["title"], proof["rust_deleted"], 200)
            assert collection.json()["items"] == []
        assert [snapshot(c, fc, row) for row in records] == after
        proof["old_write_retained"] = written["id"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = args.evidence.resolve()
    assert evidence.is_relative_to(lab_dir) and re.fullmatch(r"rollback-ownership-[a-zA-Z0-9-]+", evidence.name)
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target") and binary.name == "astering"
    evidence.mkdir()
    with binary.open("rb") as source:
        proof = {"profile": binary.parent.name, "binary_sha256": file_digest(source, "sha256").hexdigest()}
    for key in ("cache_positive", "legacy_positive", "legacy_cache_positive", "legacy_changes", "legacy_deleted",
                "rust_deleted", "rust_revoked", "rust_owner"):
        proof[key] = {}
    status = 1
    try:
        with TemporaryDirectory(dir=lab_dir) as work:
            exercise(Path(work), proof)
        status = 0
    except (AssertionError, RuntimeError) as error:
        proof["failure"] = str(error)
        raise
    finally:
        (evidence / "evidence.json").write_text(json.dumps(proof, indent=2) + "\n")
        (evidence / "checks.exit").write_text(f"{status}\n")
    print("PASS .81 → Rust → .81 CLI revoke and delete → Rust; data, files and access verified")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
