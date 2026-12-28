"""Project history across .81 and Rust. Disposable synthetic database and files only."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import os
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import requests

from attachment_contention import hold_project, wait_for_pair
from identity_contract import login, user
from restore import ROOT, database, drive, dump, lab, new, old, restore, verify_lab
from traffic_http import sql

COMMENT = "private-" + uuid4().hex
SAVED = "checkpoint-" + uuid4().hex
AFTER = "later-" + uuid4().hex
SCHEMA = {"$schema": "urn:fixture"}
PNG = drive["png"]()
PATCH = "application/json-patch+json"


def save(name=SAVED):
    return {"name": name, "request_id": uuid4().hex}


def apply(plan):
    return {"request_id": uuid4().hex, "expected_current_hash": plan["current_hash"],
            "plan_hash": plan["plan_hash"]}


def change(field, value, op="replace"):
    return {"op": op, "path": "/" + field, "value": value}


@dataclass(repr=False)
class Account:
    uid: int
    name: str
    token: str


def register(host, peer):
    uid, details = user(host)
    token, _ = login(peer, details)
    return Account(uid, details["username"], token)


@dataclass(repr=False)
class Site:
    host: str
    owner: Account
    legacy: bool = False

    def send(self, path, body=None, code=200, *, actor=None, method=None, files=None, headers=None):
        auth = self.owner if actor is None else actor
        method = method or ("POST" if body is not None or files else "GET")
        fields = {"Origin": lab["ORIGIN"], **(headers or {})}
        if auth:
            fields["Authorization"] = "Bearer " + auth.token
        if method == "PATCH":
            fields["Content-Type"] = PATCH
        with requests.Session() as session:
            session.trust_env = False
            reply = session.request(method, self.host + "/v2" + path, headers=fields, json=body,
                                    files=files, timeout=18, allow_redirects=False)
        if code is not None:
            assert reply.status_code == code, (self.legacy, method, path, code, reply.status_code)
        if "/versions" in path and ("/files/" not in path or reply.status_code >= 400):
            assert "no-store" in reply.headers.get("Cache-Control", ""), (method, path, reply.status_code)
            assert COMMENT not in reply.text
            if reply.status_code in (401, 403, 404):
                assert SAVED not in reply.text and AFTER not in reply.text
        return reply

    def __call__(self, path, *args, **kwargs):
        reply = self.send(path, *args, **kwargs)
        return reply.json() if reply.content and reply.status_code < 300 else {}

    def add(self, path, **body):
        return self(path, body, 201)["id"]

    def grant(self, project, member, level):
        self(project + "/users", dict(username=member.name, permission=level), 201)

    def upload(self, files, task):
        row = self("/drive/files", files={"file": ("sample.png", PNG)})
        fid = int(row["file_id"])
        blob = files / str(fid)
        assert not blob.is_symlink() and blob.is_file() and blob.read_bytes() == PNG
        # The isolated .81 container runs as UID 1000. Rust's host-side
        # fixture creates private files as its caller. Do not relax file modes.
        if blob.stat().st_uid != 1000:
            os.chown(blob, 1000, 1000)
        aid = self(f"/drive/files/{fid}/attach", dict(task_id=task, revision=row["revision"]))["id"]
        return fid, aid


def setup(writer, parent=None):
    project = writer.add("/projects", title="History", **({"parent_project_id": parent} if parent else {}))
    root = f"/projects/{project}"
    tid = writer.add(root + "/tasks", title=SAVED)
    return root, f"/tasks/{tid}", root + "/versions"


def path_of(collection, record):
    return collection + "/" + str(record["id"])


def persisted(db, project):
    pid = int(project.split("/")[-1])
    v = f"project_id={pid}"
    task = f"task_id IN (SELECT id FROM tasks WHERE {v})"
    scope = {
        "projects": f"id={pid}", "tasks": v, "project_views": v,
        "project_versions": v, "project_version_counters": v, "project_version_schedules": v,
        "project_version_objects": v, "project_version_file_refs": v, "project_version_task_refs": v,
        "project_version_entities": f"version_id IN (SELECT id FROM project_versions WHERE {v})",
        "users_projects": v, "team_projects": v, "task_comments": task, "task_attachments": task,
        "task_routines": task, "task_routine_checkins": task, "task_routine_progress": task,
        "task_assignees": task, "task_reminders": task, "task_buckets": task, "task_positions": task,
    }
    # Transaction identity and location also catch rewrites with identical values.
    return sql(db, " UNION ALL ".join(
        f"SELECT '{table}', array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM {table} WHERE {where}"
        for table, where in scope.items()) + " ORDER BY 1")


def invalid(db, writer, peer):
    root, task, path = setup(writer)
    record = writer(path, save() | SCHEMA)
    v = path_of(path, record)
    preview, entities = v + "/preview", v + "/entities"
    for endpoint, default in [(path, 24), (entities, 50), (preview, 50)]:
        for query in ["?page=", "?per_page=", "?page=&per_page="]:
            page = writer(endpoint + query)
            assert page.get("changes", page)["per_page"] == default
        for query in ["?page=10000001", "?page=0", "?page=bad", "?per_page=101"]:
            writer(endpoint + query, code=422)
    plan = peer(preview)
    before = persisted(db, root)
    for url in ["/projects/bad/versions", path + "/0", path + "/bad", path + "/bad/preview",
                path + "/x/entities", v + "/files/0", v + "/files/x", entities + "/unknown/12"]:
        writer(url, code=422)
    for url in [entities + "/task/x", entities + "/task/0"]:
        writer(url, code=404)
    for url, body, method in [(path, save(), "POST"), (v + "/restore", apply(plan), "POST"),
                              (v, {"confirm_name": SAVED}, "DELETE"),
                              (path + "/schedule", {"enabled": True}, "PUT")]:
        for extra in [dict(owner_id=writer.owner.uid), dict(project_id=int(root.split("/")[-1]))]:
            writer(url, body | extra, 422, method=method)
        writer(url, [*body.values()], 422, method=method)
    for body in [dict(request_id=uuid4().hex), dict(name=SAVED), dict(save(), request_id="x" * 81)]:
        writer(path, body, 422)
    writer(v, {"confirm_name": SAVED + " "}, 422, method="DELETE")
    writer(v + "/restore", dict(apply(plan), expected_current_hash="bad"), 422)
    assert persisted(db, root) == before
    operation = apply(plan)
    result = writer(v + "/restore", operation | SCHEMA)
    assert result["verified"] and peer(v + "/restore", operation)["version"]["id"] == result["version"]["id"]
    peer(v, dict(confirm_name=SAVED, **SCHEMA), 204, method="DELETE")
    writer(v, code=404)


def schedule(db, go, rust):
    root, _, path = setup(go)
    endpoint = path + "/schedule"
    old = go(endpoint)
    assert old["enabled"] is False and not rust(endpoint)["enabled"]
    for body in ({}, {"enabled": None}):
        rust(endpoint, dict(enabled=True, **SCHEMA), method="PUT")
        before = persisted(db, root)
        rust(endpoint, body, 422, method="PUT")
        assert persisted(db, root) == before
        assert not go(endpoint, body, method="PUT")["enabled"] and not rust(endpoint)["enabled"]
    for site in (rust, go):
        site(endpoint, dict(enabled="false"), 422, method="PUT")
        site(endpoint, dict(enabled=1), 422, method="PUT")
        site(endpoint, old, 422, method="PUT")
        site(endpoint, [], 304, method="PATCH")
        site(endpoint, [change("time_zone", "UTC")], 422, method="PATCH")
        assert not site(endpoint)["enabled"]
    go(endpoint, [change("enabled", True)], 422, method="PATCH")
    assert not rust(endpoint)["enabled"]
    on = rust(endpoint, [change("enabled", False, "test"), change("enabled", True)], method="PATCH")
    assert on["enabled"] and go(endpoint)["next_run_at"][:19] == on["next_run_at"][:19]
    rust(endpoint, [change("enabled", False, "test")], 409, method="PATCH")
    rust(endpoint, [change("enabled", True)], 304, method="PATCH")
    assert rust(endpoint) == on
    go(endpoint, [change("enabled", False)], 422, method="PATCH")
    assert not rust(endpoint, [change("enabled", False)], method="PATCH")["enabled"]
    assert go(endpoint) == old and not go(path)["total"]


def facts(db, root):
    pid = int(root.split("/")[-1])
    target = f"task_id IN (SELECT id FROM tasks WHERE project_id={pid})"
    rows = {k: target for k in ("task_comments", "task_routine_checkins", "task_routine_progress", "time_entries")}
    rows.update({k: f"project_id={pid}" for k in ("users_projects", "team_projects", "link_shares",
                                              "project_version_schedules")})
    return sql(db, " UNION ALL ".join(
        f"SELECT '{table}', array_agg(row_to_json(r)::text ORDER BY row_to_json(r)::text) "
        f"FROM {table} r WHERE {where}" for table, where in rows.items()) + " ORDER BY 1")


def config(site, task, amount):
    route = task + "/routine"
    revision = site(route)["revision"]
    zone = "Asia/Shanghai" if datetime.now(timezone.utc).hour != 15 else "UTC"
    options = dict(enabled=True, timezone=zone, revision=revision)
    if amount > 1:
        options.update(target=amount, unit="次")
    return site(route, options, method="PUT")["routine"]


def media(site, url, member):
    image = site.send(url, actor=member)
    assert image.content == PNG and image.headers["Content-Type"] == "image/png"
    validators = {"If-None-Match": image.headers["ETag"]}
    again = site.send(url, code=304, actor=member, headers=validators)
    assert not again.content
    for result in (image, again):
        assert result.headers["Cache-Control"] == "private, no-cache"
        assert {"authorization", "cookie"} <= set(result.headers["Vary"].lower().replace(",", " ").split())
    return validators


@contextmanager
def finish_metadata(db, site, task):
    """Wait for the .81 listener in sequential fixtures only.

    The Go attachment/comment response can precede its task -> project
    timestamp transaction. An immediate Go save takes those locks in reverse.
    Require that this write actually committed before testing snapshots.
    The contention, revocation and no-deadlocks checks stay independent.
    """
    if not site.legacy:
        yield
        return
    tid = int(task.split("/")[-1])

    def stamps():
        return sql(db, f"""SELECT t.xmin::text,p.xmin::text FROM tasks t
                         JOIN projects p ON p.id=t.project_id WHERE t.id={tid}""").split("|")

    before = stamps()
    yield
    deadline = time.monotonic() + 5
    while True:
        t, p = stamps()
        if t == p and t not in before:
            return
        assert time.monotonic() < deadline, "missing .81 task and project timestamp commit"
        time.sleep(.04)


def transfer(db, files, writer, peer, prior, present):
    root, task, path = setup(writer)
    pid, tid = int(root.split("/")[-1]), int(task.split("/")[-1])
    check_task = "/tasks/" + str(writer.add(root + "/tasks", title="check"))
    binary = config(writer, check_task, 1)
    progress = config(writer, task, 3)
    writer.grant(root, prior, 2)
    with finish_metadata(db, writer, task):
        original, aid = writer.upload(files, tid)
    record = writer(path, save())
    v = path_of(path, record)
    preview, restore_url = v + "/preview", v + "/restore"
    resource = v + "/files/" + str(original)
    assert record["file_count"] == 1 and record["referenced_file_bytes"] == len(PNG)
    assert peer(v)["content_hash"] == record["content_hash"]
    assert peer(v + f"/entities/task/{tid}")["content"]["title"] == SAVED
    validators = [media(site, resource, prior) for site in (writer, peer)]
    lost = apply(peer(preview, actor=prior))
    peer(root + "/users/" + prior.name, code=204, method="DELETE")
    for site, headers in zip((writer, peer), validators):
        site.send(resource, code=403, actor=prior, headers=headers)
        site(restore_url, lost, 403, actor=prior)
        site(preview, code=403, actor=prior)
    writer.grant(root, present, 1)
    peer(path + "/schedule", dict(enabled=True), method="PUT")
    guest_share = writer(root + "/shares", dict(name="temporary", permission=1), 201)
    auth = peer("/shares/" + guest_share["hash"] + "/auth", {})
    guest = Account(0, "", auth["token"])
    with finish_metadata(db, peer, task):
        peer(task + "/attachments/" + str(aid), code=204, method="DELETE")
    with finish_metadata(db, peer, task):
        later, retained = peer.upload(files, tid)
    assert later != original
    # Exercise both the historic lazy-image attribute and ordinary canonical links.
    attr = "data-src" if peer.legacy else "src"
    text = f'<img {attr}="/api/v2{task}/attachments/{retained}"> {COMMENT}'
    with finish_metadata(db, peer, task):
        comment = peer(task + "/comments", dict(comment=text), 201, actor=present)
    assert comment["comment"] == text
    peer(task + "/routine/progress", dict(date=progress["date"], revision=progress["revision"], amount=2),
         actor=present)
    peer(task, [change("title", AFTER)], method="PATCH", actor=present)
    plan = peer(preview)
    # A factual check-in made after review must survive, even when the version
    # operation uses the plan from before the entry was written.
    actual = writer(check_task + "/routine/check-in",
                    dict(date=binary["date"], completed=True), actor=present)
    assert actual["routine"]["completed_by_id"] == present.uid
    complete = writer(preview)
    assert complete["current_hash"] == plan["current_hash"] and complete["plan_hash"] == plan["plan_hash"]
    assert complete["preserved"] == dict(permissions=True, comments=1, comment_attachments=1,
                                         progress=1, checkins=1, time_entries=0)
    assert complete["can_restore"] and complete["changes"]["total"] >= 2
    body = apply(plan)
    for site in (writer, peer):
        site(root, actor=guest)
        site(path, code=403, actor=guest)
        site(resource, code=403, actor=guest)
        site(resource, code=401, actor=False)
        site(path + "/schedule", code=403, actor=present)
        site(v, dict(confirm_name=SAVED), 403, method="DELETE", actor=present)
        site(restore_url, body, 403, actor=present)
        visible = site(preview, actor=present)
        assert not visible["can_restore"] and visible["plan_hash"] != plan["plan_hash"]
        site(restore_url, apply(visible), 409)
    frozen = facts(db, root)
    submitted = peer(restore_url, body)
    assert submitted["verified"] and submitted["project_id"] == pid
    checkpoint = path_of(path, submitted["version"])
    assert writer(restore_url, body)["version"]["id"] == submitted["version"]["id"]
    live = submitted["id_map"]["attachments"][str(aid)]
    assert live not in (aid, retained)
    for site in (writer, peer):
        assert site(task, actor=present)["title"] == SAVED
        assert site(root, actor=present)["max_permission"] == 1
        site(root, actor=prior, code=403)
        assert site(root, actor=guest)["id"] == pid
        assert site(check_task + "/routine")["completed_by_id"] == present.uid
        assert site(task + "/routine")["current_amount"] == 2
        for key in (retained, live):
            assert site.send(f"{task}/attachments/{key}", actor=present).content == PNG
        media(site, resource, present)
        media(site, checkpoint + "/files/" + str(original), present)
        assert site(path + "/schedule")["enabled"]
        assert facts(db, root) == frozen
    # The safety version has the post-checkpoint article and later attachment.
    # Roll back using the opposite generation, keeping all facts and current ACLs.
    before = path + "/" + str(submitted["before_version_id"])
    undo = apply(peer(before + "/preview"))
    reverted = writer(before + "/restore", undo)
    assert peer(before + "/restore", undo)["version"]["id"] == reverted["version"]["id"]
    assert peer(task)["title"] == AFTER and facts(db, root) == frozen
    assert (files / str(original)).read_bytes() == PNG and (files / str(later)).read_bytes() == PNG
    assert writer.send(f"{task}/attachments/{retained}", actor=present).content == PNG
    assert peer(check_task + "/routine")["completed_by_id"] == present.uid
    assert peer(task + "/routine")["current_amount"] == 2
    peer(path + "/schedule", dict(enabled=False), method="PUT")


@contextmanager
def fail_at_commit(db):
    sql(db, """CREATE FUNCTION fail_checkpoint() RETURNS trigger AS $$
                  BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$ LANGUAGE plpgsql;
               CREATE CONSTRAINT TRIGGER fail_checkpoint AFTER INSERT OR DELETE ON project_versions
               DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_checkpoint()""")
    try:
        yield
    finally:
        sql(db, "DROP TRIGGER fail_checkpoint ON project_versions; DROP FUNCTION fail_checkpoint()")


def commit_failure(db, files, writer, peer):
    root, task, path = setup(writer)
    with finish_metadata(db, writer, task):
        fid, aid = writer.upload(files, int(task.split("/")[-1]))
    v = path_of(path, writer(path, save()))
    image = v + f"/files/{fid}"
    with finish_metadata(db, peer, task):
        peer(task + f"/attachments/{aid}", code=204, method="DELETE")
    peer(task, [change("title", AFTER)], method="PATCH")
    operation = apply(peer(v + "/preview"))
    before = persisted(db, root)
    with fail_at_commit(db):
        writer(path, save(), 500)
        assert before == persisted(db, root)
        writer(v + "/restore", operation, 500)
        assert before == persisted(db, root)
        writer(v, dict(confirm_name=SAVED), 500, method="DELETE")
        assert before == persisted(db, root)
    assert peer(task)["title"] == AFTER and peer(path)["total"] == 1
    assert peer.send(image).content == PNG and (files / str(fid)).read_bytes() == PNG
    restored = peer(v + "/restore", operation)
    assert restored["verified"] and writer(task)["title"] == SAVED
    assert writer(v + "/restore", operation)["version"]["id"] == restored["version"]["id"]
    assert writer(path)["total"] == 3
    return task, v, operation, restored["version"]["id"], image


def contend(db, go, rust):
    root, task, path = setup(go)
    request = save()

    def together(first, second):
        with hold_project(db, int(root.split("/")[-1])) as lock:
            jobs = pool.submit(first), pool.submit(second)
            wait_for_pair(db, lock, jobs)
        return tuple(job.result() for job in jobs)

    with ThreadPoolExecutor(max_workers=2) as pool:
        a, b = together(lambda: go(path, request), lambda: rust(path, request))
        assert a["id"] == b["id"] and a["content_hash"] == b["content_hash"]
        assert rust(path)["total"] == 1
        v = path_of(path, a)
        for site in (go, rust):
            site(path, dict(request, name=AFTER), 409)
        rust(task, [change("title", AFTER)], method="PATCH")
        plan = go(v + "/preview")
        operation = apply(plan)
        url = v + "/restore"
        a, b = together(lambda: go(url, operation), lambda: rust(url, operation))
        assert a["verified"] and b["verified"] and a["version"]["id"] == b["version"]["id"]
        assert a["before_version_id"] == b["before_version_id"]
        assert go(path)["total"] == 3 and go(task)["title"] == SAVED
        go(task, [change("title", AFTER + "-2")], method="PATCH")
        plan = rust(v + "/preview")
        original, conflicting = apply(plan), apply(plan)
        pair = together(lambda: go.send(url, original, None), lambda: rust.send(url, conflicting, None))
        assert sorted(reply.status_code for reply in pair) == [200, 409]
        winner = next(reply.json() for reply in pair if reply.status_code == 200)
        assert winner["verified"] and rust(path)["total"] == 5 and rust(task)["title"] == SAVED
        before = persisted(db, root)
        for site, body, result in zip((rust, go), (original, conflicting), pair):
            if result.status_code == 200:
                assert site(url, body)["version"]["id"] == winner["version"]["id"]
            else:
                site(url, body, 409)
        assert persisted(db, root) == before


def recheck(db, go, rust, member):
    team = go.add("/teams", name="Inherited grant")
    members = f"/teams/{team}/members"
    rust(members, dict(username=member.name), 201)
    parent = rust.add("/projects", title="Parent")
    go(f"/projects/{parent}/teams", dict(team_id=team, permission=2), 201)
    root, task, path = setup(go, parent)
    project = int(root.split("/")[-1])
    v = path_of(path, rust(path, save()))
    go(task, [change("title", AFTER)], method="PATCH")
    plan = go(v + "/preview", actor=member)
    assert plan["can_restore"] and rust(root, actor=member)["max_permission"] == 2
    operation = apply(plan)
    url = v + "/restore"
    before = persisted(db, root)
    with ThreadPoolExecutor(max_workers=2) as pool:
        with hold_project(db, project) as lock:
            requests = [pool.submit(site.send, url, operation, None, actor=member) for site in (go, rust)]
            wait_for_pair(db, lock, requests)
            sql(db, f"DELETE FROM team_members WHERE user_id={member.uid} AND team_id={team}")
        status = [proc.result().status_code for proc in requests]
        assert status == [403, 403], status
    assert before == persisted(db, root)
    assert rust(task)["title"] == AFTER and go(path)["total"] == 1
    go(members, dict(username=member.name), 201)
    restored = rust(url, operation, actor=member)
    assert restored["verified"] and go(task)["title"] == SAVED
    assert go(url, operation, actor=member)["version"]["id"] == restored["version"]["id"]
    rust(members + "/" + member.name, code=204, method="DELETE")
    after = persisted(db, root)
    for site in (go, rust):
        site(url, operation, 403, actor=member)
        site(v, code=403, actor=member)
    assert after == persisted(db, root)


def replay(db, site, archive):
    for task, v, operation, restored, image in archive:
        root = v.split("/versions/")[0]
        before = persisted(db, root)
        assert site(v + "/restore", operation)["version"]["id"] == restored
        assert site(task)["title"] == SAVED and site.send(image).content == PNG
        assert before == persisted(db, root)


def audit(db):
    result = sql(db, (ROOT / "server/crates/app/src/versions/audit.sql").read_text())
    checkpoints, *counts = map(int, result.split("|"))
    invalid, objects, size, unlinked, schedules, orphan = counts[:6], *counts[6:]
    assert checkpoints and objects and size
    assert not any(invalid) and not (unlinked or schedules or orphan)
    assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
    print(f"PASS audited {checkpoints} checkpoints, manifests, references and receipts, no deadlocks")


def main():
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "base", root / "files"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files.mkdir()
        archive = []
        with old(db, files) as first, new(db, files, enable_registration=True) as second:
            owner, prior, present = [register(second, first) for _ in range(3)]
            go, rust = Site(first, owner, True), Site(second, owner)
            schedule(db, go, rust)
            print("PASS schedule PUT and PATCH including legacy empty/null disable and real state transitions")
            for writer, peer, label in ((go, rust, ".81 -> Rust"), (rust, go, "Rust -> .81")):
                invalid(db, writer, peer)
                print("PASS", label, "paging, route and payload validation, receipts and deletion")
                transfer(db, files, writer, peer, prior, present)
                print("PASS", label, "restore and undo with current grants, comments, media and routine facts")
                archive.append(commit_failure(db, files, writer, peer))
                print("PASS", label, "deferred commit failures and retry from the other process")
            contend(db, go, rust)
            print("PASS overlapping saves, matching restores and competing previews across two writers")
            recheck(db, go, rust, prior)
            print("PASS inherited administrator revoked while both restores wait, regrant and revoked replay")
        with old(db, files) as first:
            replay(db, Site(first, owner, True), archive)
        with new(db, files) as second:
            replay(db, Site(second, owner), archive)
        print("PASS sequential restart on .81 and Rust reads both receipts and original files")
        audit(db)


if __name__ == "__main__":
    main()
