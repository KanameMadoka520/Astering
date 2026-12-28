"""SDK-110..130 on an isolated .81 → Rust → .81 clone.

Never follow an authorization URL or redeem a valid receipt. Successful provider
exchanges belong exclusively to provider_http.py's in-process protocol fixtures.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile

from automation_contract import login
from restore import compose, created, database, dump, lab, new, old, out, restore, verify_lab
from tasks_contention import observe, wait
from teams_contract import OWNER, EDITOR, OTHER, READER, Side
from traffic_http import sql

ROOT = "/migration/"
FILES = ("csv", "ticktick", "wekan", "vikunja-file")
LOCAL = (*FILES, "planka")
CLOUD = ("microsoft-todo", "todoist", "trello")
SIMPLE = {"mapping": [{"column_index": 0, "attribute": "title"}]}
ZERO = "0001-01-01T00:00:00Z"


@contextmanager
def providers(db, files):
    """Enable literal synthetic client IDs in a new container on the internal lab network."""
    assert db in created
    os.chown(files, 1000, 1000)
    options = dict(DATABASE_DATABASE=db, FILES_BASEPATH="/private",
                   MAILER_ENABLED="false", WEBHOOKS_ENABLED="false")
    for p in ("TODOIST", "MICROSOFTTODO", "TRELLO"):
        prefix = "MIGRATION_" + p + "_"
        options[prefix + "ENABLE"] = "true"
        options[prefix + ("KEY" if p == "TRELLO" else "CLIENTID")] = "client-fixture"
        if p != "TRELLO":
            options[prefix + "CLIENTSECRET"] = "fixture-not-in-url"
    env = [part for key, value in options.items() for part in ("-e", "ASTERING_" + key + "=" + value)]
    instance = out(*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
                   "-v", str(files) + ":/private", *env, "baseline")
    try:
        base = f'http://{lab["address"](instance)}:3456/api'
        lab["wait_for_service"](base)
        yield base
    finally:
        sp.run(["docker", "stop", "-t", "8", instance], check=True, stdout=sp.DEVNULL)


def form(data, cfg=None):
    files = [("import", ("sample", data))]
    if cfg is not None:
        files.append(("config", (None, json.dumps(cfg))))
    return files


def status(api, name, actor):
    s = api(ROOT + name + "/status", actor).json()
    assert set(s) - {"$schema"} == {"id", "migrator_name", "started_at", "finished_at",
                                    "error_kind", "error_message"}
    if s["id"] == 0:
        assert s["started_at"] == s["finished_at"] == ZERO
        assert not s["migrator_name"] and not s["error_kind"] and not s["error_message"]
    else:
        assert s["id"] > 0 and s["migrator_name"] == name and s["started_at"] != ZERO
    return s


def finish(api, name, actor, previous, error=""):
    stop = time.monotonic() + 10
    while time.monotonic() < stop:
        s = status(api, name, actor)
        if s["id"] > previous and s["finished_at"] != ZERO:
            assert s["error_kind"] == error, (name, actor, error, s["error_kind"])
            assert bool(s["error_message"]) == (error == "detail")
            assert datetime.fromisoformat(s["finished_at"]) >= datetime.fromisoformat(s["started_at"])
            return s["id"]
        time.sleep(.035)
    raise AssertionError(("missing fresh terminal status", name, actor, previous))


def start(api, name, actor, files, *, key=None, error=""):
    before = status(api, name, actor)["id"]
    r = api(ROOT + name + "/migrate", key or actor, files=files)
    assert r.json()["message"] == "Migration was started successfully."
    return finish(api, name, actor, before, error)


def stable(db, *, jobs=False):
    # No new records, replacements or in-place edits on rejected requests.
    tables = ["projects", "tasks", "task_positions", "task_buckets", "labels", "label_tasks",
              "task_relations", "task_comments", "task_attachments", "aster_notes", "saved_filters"]
    if jobs:
        tables.append("migration_status")
    return sql(db, "SELECT " + ",".join(
        f"(SELECT row(count(*),sum(xmin::text::bigint)) FROM {name})" for name in tables))


def disabled(api):
    assert set(api("/info").json()["available_migrators"]) == set(LOCAL)
    for name in CLOUD:
        path = ROOT + name
        api(path + "/auth", code=404)
        api(path + "/status", code=404)
        api(path + "/migrate", code=404, data={"state": "never-issued", "code": "synthetic"})
    print("PASS disabled providers have no auth, status or migrate endpoint")


def auth(api, db):
    assert set(api("/info").json()["available_migrators"]) == set((*LOCAL, *CLOUD))
    before = stable(db, jobs=True)
    states = set()
    for name in CLOUD:
        path = ROOT + name
        api(path + "/auth", None, 401)
        api(path + "/status", None, 401)
        api(path + "/migrate", None, 401, data={"state": "never-issued", "code": "synthetic"})
        for actor in (OWNER, EDITOR):
            url = api(path + "/auth", actor).json()["url"]
            assert "fixture-not-in-url" not in url and url.startswith("https://")
            host = {"microsoft-todo": "login.microsoftonline.com", "trello": "trello.com",
                    "todoist": "todoist.com" if api.legacy else "app.todoist.com"}[name]
            assert urlsplit(url).hostname == host
            q = parse_qs(urlsplit(url).query)
            if name == "trello":
                assert q["scope"] == ["read"] and q["key"] == ["client-fixture"]
                assert q["expiration"] == ["never" if api.legacy else "1hour"]
                q = parse_qs(urlsplit(q["return_url"][0]).query)
            else:
                assert q["client_id"] == ["client-fixture"]
                scope = "data:read" if name == "todoist" else "tasks.read tasks.read.shared"
                assert q["scope"][0].lower() == scope
                if not api.legacy:
                    assert q["code_challenge_method"] == ["S256"] and len(q["code_challenge"][0]) == 43
            value = q["state"][0]
            assert len(value) >= 32 and value not in states
            states.add(value)
            assert not status(api, name, actor)["id"]
        # Never pass a generated state or call a provider. The local state
        # validator runs before the token exchange in both implementations.
        for data, code in (({"state": "never-issued", "code": "synthetic"}, 400),
                           (["never-issued", "synthetic"], 422)):
            r = api(path + "/migrate", code=code, data=data)
            assert "fixture-not-in-url" not in r.text
        assert not status(api, name, OWNER)["id"]
    assert before == stable(db, jobs=True)
    print("PASS six distinct local grants, malformed receipts, no provider or migration writes")


def issue(api, alias, scopes, actor=OWNER):
    doc = api("/tokens", actor, code=201, data={"title": "Synthetic import", "permissions": {"migration": scopes},
              "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()
    api.headers[alias] = "Bearer " + doc["token"]
    return int(doc["id"])


def permissions(api, db):
    route = "/projects/9/shares"
    link = api(route, code=201, data={"permission": 1, "name": "审阅"}).json()
    token = api("/shares/" + link["hash"] + "/auth", None, data={}).json()["token"]
    api.headers["link"] = "Bearer " + token
    key = issue(api, "read", ["csv_status"])
    before = stable(db, jobs=True)
    for name in LOCAL:
        path = ROOT + name
        api(path + "/status", None, 401)
        api(path + "/status", "link", 403 if api.legacy else 401)
        api(path + "/status", "read", 200 if name == "csv" else 401)
        body = {"files": form(b"Title\nNo\n", SIMPLE if name == "csv" else None)}
        if name == "planka":
            body = {"data": {"url": "/only-relative"}}
        for actor in (None, "read", "link"):
            api(path + "/migrate", actor, 403 if actor == "link" and api.legacy else 401, **body)
    for endpoint in ("detect", "preview"):
        for actor in (None, "read", "link"):
            code = 200 if actor == "link" and api.legacy else 401
            api(ROOT + "csv/" + endpoint, actor, code,
                files=form(b"Title\nNo\n", SIMPLE if endpoint == "preview" else None))
    api("/tokens/" + str(key), code=204, method="DELETE")
    api(ROOT + "csv/status", "read", 401)
    api(route + "/" + str(link["id"]), code=204, method="DELETE")
    assert before == stable(db, jobs=True)
    print("PASS anonymous, project link, read-only key, wrong provider and revocation")


def validate(api, db):
    before = stable(db)
    runs = sql(db, "SELECT count(*) FROM migration_status")
    for cfg in ([";", '"', "", 0, SIMPLE["mapping"]], {"mapping": [[0, "title"]]}):
        for endpoint in ("preview", "migrate"):
            api(ROOT + "csv/" + endpoint, code=400, files=form(b"Title\nUnsafe\n", cfg))
    api(ROOT + "csv/preview", code=422 if api.legacy else 400, files=form(b"Title\nNo\n"))
    api(ROOT + "csv/detect", code=422 if api.legacy else 400, files=form(b""))
    api(ROOT + "vikunja-file/migrate", code=400, files=form(b"bad"))
    for data in ({}, {"url": "/only-relative"}):
        previous = status(api, "planka", OWNER)["id"]
        api(ROOT + "planka/migrate", code=400, data=data)
        if api.legacy:
            finish(api, "planka", OWNER, previous, "credentials")
        else:
            assert status(api, "planka", OWNER)["id"] == previous
    if not api.legacy:
        api(ROOT + "csv/migrate", code=422, files=form(b"Title\nOne\n", SIMPLE) + form(b"Title\nTwo\n"))
        api(ROOT + "csv/migrate", code=400, files=form(b"Title\nNo\n", {}))
    for name, data in [("wekan", b'["Unsafe"]'), ("wekan", b'{"cards":[["a","Unsafe"]]}'),
                       ("wekan", b'bad'), ("ticktick", b'bad')]:
        if api.legacy:
            start(api, name, OTHER, form(data), error="detail")
        else:
            api(ROOT + name + "/migrate", OTHER, 400, files=form(data))
    assert int(sql(db, "SELECT count(*) FROM migration_status")) == int(runs) + (6 if api.legacy else 0)
    start(api, "csv", OTHER, form(b"Title\n", SIMPLE), error="detail")
    assert before == stable(db)
    print("PASS invalid CSV configuration, positional records, malformed imports and terminal errors")


def imported(api, rows):
    for name, actor, uid, run, task, title in rows:
        assert status(api, name, actor)["id"] == run
        peer = READER if actor != READER else OWNER
        assert not status(api, name, peer)["id"]
        path = "/tasks/" + str(task)
        doc = api(path, actor).json()
        assert doc["title"] == title and doc["created_by"]["id"] == uid
        api(path, peer, 403)
        if name == "csv":
            assert doc["done"] and doc["priority"] == 5
            assert {label["title"] for label in doc["labels"]} == {"校准", "test"}
            assert doc["due_date"].startswith("2027-01-02")
        elif name == "ticktick":
            assert doc["done"] and doc["due_date"].startswith("2028-01-02T03:04:05")
        elif name == "wekan":
            assert doc["done"] and "核验" in doc["description"]
        else:
            assert doc["priority"] == 3 and not doc["done"] and not doc["assignees"]
    print("PASS four durable file imports with private ownership, task values and latest status")


def uploads(api, db):
    mark = "旧版" if api.legacy else "新版"
    key = issue(api, "csv", ["csv_detect", "csv_preview", "csv_migrate", "csv_status"])
    before = stable(db, jobs=True)
    data = ("Title;Description;Done;Priority;Labels;Due Date\r\n"
            "Skip;discard;no;low;;\r\n"
            f'{mark}csv;"甲;\n乙";yes;urgent;"校准, test";2027-01-02\r\n').encode()
    det = api(ROOT + "csv/detect", "csv", files=form(data)).json()
    assert det["delimiter"] == ";" and len(det["preview_rows"]) == 2
    assert [m["attribute"] for m in det["suggested_mapping"]] == [
        "title", "description", "done", "priority", "labels", "due_date"]
    cfg = {k: det[k] for k in ("delimiter", "quote_char", "date_format")}
    cfg.update(mapping=det["suggested_mapping"], skip_rows=1, future_field=True)
    preview = api(ROOT + "csv/preview", "csv", files=form(data, cfg)).json()
    assert preview["total_rows"] == 1 and len(preview["tasks"]) == 1
    task = preview["tasks"][0]
    assert task["title"] == mark + "csv" and task["description"] == "甲;\n乙" and task["done"]
    assert task["labels"] == ["校准", "test"] and task["priority"] == 5
    assert before == stable(db, jobs=True)
    board = {"title": mark + "看板", "lists": [{"_id": "a", "title": "归档"}],
             "cards": [{"_id": "c", "title": mark + "wekan", "listId": "a", "description": "**核验**",
                        "archived": True, "labelIds": None}], "comments": None}
    tick = ("Folder Name,List Name,Title,Status,Due Date,taskId,parentId\n"
            f"X,时区,{mark}ticktick,2,2028-01-02T03:04:05+0000,1,\n").encode()
    buf = BytesIO()
    # Existing IDs in the source must never grant access or replace live data.
    with ZipFile(buf, "w") as archive:
        archive.writestr("VERSION", "v2.7.1-aster.81")
        archive.writestr("data.json", json.dumps([{"id": 9, "title": mark + "备份",
            "tasks": [{"id": 121, "title": mark + "vikunja-file", "priority": 3}]}]))
    historic = "SELECT xmin::text,title,owner_id FROM projects WHERE id=9"
    original = sql(db, historic)
    rows = []
    for name, actor, body in (("csv", OWNER, form(data, cfg)), ("ticktick", READER, form(tick)),
                             ("wekan", EDITOR, form(json.dumps(board).encode())),
                             ("vikunja-file", OTHER, form(buf.getvalue()))):
        uid = api("/user", actor).json()["id"]
        run = start(api, name, actor, body, key="csv" if name == "csv" else None)
        title = mark + name
        tid, owner, pid = map(int, sql(db, f"""SELECT t.id,p.owner_id,p.id FROM tasks t
            JOIN projects p ON t.project_id=p.id WHERE t.title='{title}'""").split("|"))
        assert owner == uid and pid != 9 and tid != 121
        assert sql(db, f"""SELECT active_user_id IS NULL AND finished_at IS NOT NULL AND user_id={uid}
            FROM migration_status WHERE id={run} AND migrator_name='{name}'""") == "t"
        rows.append((name, actor, uid, run, tid, title))
    assert sql(db, historic) == original
    api("/tokens/" + str(key), code=204, method="DELETE")
    api(ROOT + "csv/migrate", "csv", 401, files=form(data, cfg))
    imported(api, rows)
    return rows


def expiring(api, query):
    kid = issue(api, "short", ["csv_status", "csv_migrate"], EDITOR)
    # Only in the synthetic clone. Use the same DB clock as key validation.
    assert query(f"""UPDATE api_tokens SET expires_at=(clock_timestamp() AT TIME ZONE 'UTC')+
                 interval '2 seconds' WHERE id={kid} RETURNING 1""") == "1"
    return kid


def blocked(query, pid):
    wait(lambda: query(f"""SELECT EXISTS (SELECT FROM pg_stat_activity WHERE
        datname=current_database() AND {pid}=ANY(pg_blocking_pids(pid)))""") == "t",
         5, "operation never queued behind its database barrier")


def expired(query, kid):
    wait(lambda: query(f"""SELECT expires_at<=clock_timestamp() AT TIME ZONE 'UTC'
        FROM api_tokens WHERE id={kid}""") == "t", 5, "key did not expire")


def waiting(api, db):
    # A status poll may release an abandoned job. If the account grant expires
    # while blocked, both status recovery and INSERT must be rolled back.
    with ThreadPoolExecutor(1) as pool, observe(db) as lock, observe(db) as query:
        for action in ("migrate", "status"):
            if action == "status":
                stale = int(query("""INSERT INTO migration_status(user_id,active_user_id,started_at,migrator_name)
                    SELECT id,id,clock_timestamp()-interval '1 hour','csv' FROM users
                    WHERE username='editor' RETURNING id"""))
            before = stable(db, jobs=True)
            kid = expiring(api, query)
            pid = int(lock("BEGIN; LOCK TABLE migration_status IN ACCESS EXCLUSIVE MODE; SELECT pg_backend_pid()"))
            try:
                upload = form(b"Title\nToo Late\n", SIMPLE) if action == "migrate" else None
                run = pool.submit(api, ROOT + "csv/" + action, "short", 401, files=upload)
                blocked(query, pid)
                expired(query, kid)
            finally:
                assert lock("ROLLBACK; SELECT 1") == "1"
            run.result(timeout=5)
            assert before == stable(db, jobs=True)
            if action == "status":
                s = status(api, "csv", EDITOR)
                assert s["id"] == stale and s["error_kind"] == "interrupted" and s["finished_at"] != ZERO
    print("PASS expiry while claiming or recovering a stale status rolls back and denies access")


def worker(api, peer, db):
    # Hold the worker only after the actual task INSERT. The other process
    # still has to read status and arbitrate conflicting claims independently.
    sql(db, """CREATE FUNCTION hold_import() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN PERFORM pg_advisory_xact_lock(71500,741); RETURN NEW; END $$;
             CREATE TRIGGER hold_import AFTER INSERT ON tasks
             FOR EACH ROW WHEN (NEW.title='ExpiryBarrier') EXECUTE FUNCTION hold_import()""")
    before = stable(db)
    with observe(db) as lock, observe(db) as query:
        kid = expiring(api, query)
        pid = int(lock("SELECT pg_backend_pid() FROM pg_advisory_lock(71500,741)"))
        try:
            api(ROOT + "csv/migrate", "short", files=form(b"Title\nExpiryBarrier\n", SIMPLE))
            blocked(query, pid)
            run = status(peer, "csv", EDITOR)
            assert run["id"] and run["finished_at"] == ZERO and not run["error_kind"]
            assert query("SELECT EXISTS(SELECT 1 FROM tasks WHERE title='ExpiryBarrier')") == "f"
            busy = peer(ROOT + "wekan/migrate", EDITOR, 412, files=form(b'{"title":"Rejected"}'))
            assert busy.json()["code"] == 14005
            start(peer, "csv", OTHER, form(b"Title\n", SIMPLE), error="detail")
            assert query("SELECT count(*) FROM migration_status WHERE active_user_id IS NOT NULL") == "1"
            expired(query, kid)
        finally:
            assert lock("SELECT pg_advisory_unlock(71500,741)") == "t"
        assert finish(peer, "csv", EDITOR, run["id"] - 1, "credentials") == run["id"]
        assert query("SELECT count(*) FROM migration_status WHERE active_user_id IS NOT NULL") == "0"
    assert before == stable(db)
    sql(db, "DROP TRIGGER hold_import ON tasks; DROP FUNCTION hold_import()")
    print("PASS post-INSERT expiry, two workers, busy account and independent claim, no leaked task")


def remote_busy(api, db):
    # No origin and no credentials. This must stop at the active slot before
    # local credential validation. The loopback OAuth fixture counts requests.
    uid = api("/user", EDITOR).json()["id"]
    run = int(sql(db, f"""INSERT INTO migration_status(user_id,active_user_id,started_at,migrator_name)
        VALUES({uid},{uid},clock_timestamp(),'csv') RETURNING id"""))
    try:
        before = stable(db, jobs=True)
        api(ROOT + "planka/migrate", EDITOR, 412, data={})
        assert before == stable(db, jobs=True)
    finally:
        sql(db, f"DELETE FROM migration_status WHERE id={run}")
    print("PASS existing file claim takes precedence over Planka login")


def check(db, files):
    with providers(db, files) as url:
        api = login(url, True)
        auth(api, db)
        permissions(api, db)
        validate(api, db)
        remote_busy(api, db)
        legacy = uploads(api, db)
    with new(db, files, cloud_probe=True) as url:
        api = login(url)
        imported(api, legacy)
        auth(api, db)
        permissions(api, db)
        validate(api, db)
        remote_busy(api, db)
        current = uploads(api, db)
        waiting(api, db)
        with new(db, files) as other:
            peer = Side(other, api.headers, False)
            disabled(peer)
            worker(api, peer, db)
            imported(peer, current)
    with old(db, files) as url:
        api = login(url, True)
        disabled(api)
        imported(api, current)
        assert status(api, "csv", EDITOR)["error_kind"] == "credentials"
        assert status(api, "csv", OTHER)["error_kind"] == "detail"
    print("PASS .81 → Rust → .81 import contracts and failed job history")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        check(db, files)
