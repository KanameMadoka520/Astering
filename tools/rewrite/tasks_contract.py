"""SDK-174..177, 240..242, 244..247, 263 and 269 on a disposable .81 clone."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

from automation_contract import login
from export_http import legacy_comment
from record_contention import compete
from restore import database, dump, new, old, restore, transfer, verify_lab
from routine_contract import change, patch, project
from teams_contract import OWNER, READER, EDITOR, OTHER, Side
from traffic_http import sql


def ids(page):
    return [task["id"] for task in page["items"]]


def call(api, endpoint, method, body, who=OWNER, status=200):
    if method == "PATCH":
        return patch(api, endpoint, body, who, status)
    return api(endpoint, who, status, method=method, data=body)


def versions(db, root):
    pid = int(root.split("/")[2])
    tasks = f"SELECT id FROM tasks WHERE project_id={pid}"
    tables = {"tasks": f"project_id={pid}", "project_task_counters": f"project_id={pid}",
              "task_index_aliases": f"project_id={pid}", "favorites": f"kind=1 AND entity_id IN ({tasks})"}
    for table in ("task_buckets", "task_positions", "task_reminders", "task_assignees",
                  "task_relations", "task_unread_statuses", "label_tasks"):
        tables[table] = f"task_id IN ({tasks})"
    return sql(db, " UNION ALL ".join(
        f"SELECT '{table}', array_agg(row(xmin::text,ctid) ORDER BY ctid)::text FROM {table} WHERE {condition}"
        for table, condition in tables.items()) + " ORDER BY 1")


def batch(ids, **values):
    return {"task_ids": ids, "fields": list(values), "values": values}


def unread(api, db, tid):
    item = f"/tasks/{tid}"
    seen = item + "?expand=is_unread"
    uid = {name: api("/user", name).json()["id"] for name in (OWNER, READER)}
    sql(db, f"""INSERT INTO task_unread_statuses(task_id,user_id)
            VALUES ({tid},{uid[OWNER]}),({tid},{uid[READER]}) ON CONFLICT DO NOTHING""")
    assert all(api(seen, who).json()["is_unread"] for who in uid)
    for who in (OTHER, READER, READER):
        reply = api(item + "/read", who, method="PUT")
        assert reply.json()["message"] == "success"
        assert api(seen).json()["is_unread"]
        assert bool(api(seen, READER).json().get("is_unread")) == (who == OTHER)
    api("/tasks/999999999/read", method="PUT")
    assert sql(db, f"SELECT user_id FROM task_unread_statuses WHERE task_id={tid}") == str(uid[OWNER])
    print("PASS per-user unread flags, idempotent and inaccessible mark-read")


def access(api, db):
    root, *_ = project(api)
    c = root + "/tasks"
    original = api(c, code=201, data={"title": "授权", "due_date": "2026-03-08T12:00:00Z"}).json()
    tid = original["id"]
    item = f"/tasks/{tid}"
    index = c + f"/by-index/{original['index']}"
    search = f"/tasks?filter=id%20%3D%20{tid}"
    calendar = f"/tasks/calendar?from=2026-03-08&to=2026-03-09&project_id={root.split('/')[-1]}"
    revoke = {}
    for level in range(2):
        link = api(root + "/shares", code=201, data={"permission": level, "name": "审阅"}).json()
        token = api("/shares/" + link["hash"] + "/auth", None, data={}).json()["token"]
        api.headers["link" + str(level)] = "Bearer " + token
        revoke["link" + str(level)] = root + "/shares/" + str(link["id"])
        perms = ["read_one", "read_all", "calendar"]
        if level:
            perms += ["create", "create_bulk", "update", "update_bulk", "delete", "duplicate", "read"]
        key = api("/tokens", code=201, data={"title": "Task test",
            "permissions": {"tasks": perms, "projects": ["tasks_by_index"]},
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()
        api.headers["key" + str(level)] = "Bearer " + key["token"]
        revoke["key" + str(level)] = "/tokens/" + str(key["id"])

    before = versions(db, root)
    denied = [(c, "POST", {"title": "No"}), (c + "/bulk", "POST", {"tasks": [{"title": "No"}]}),
              (item, "PATCH", {"title": "No"}), (item, "PUT", {"title": "No"}),
              ("/tasks/bulk", "PUT", batch([tid], priority=1)), (item + "/duplicate", "POST", {}),
              (item, "DELETE", None)]
    for actor in (None, OTHER, READER, EDITOR, "link0", "link1", "key0", "key1"):
        for route in (c, item, index):
            api(route, actor, 401 if actor is None else 403 if actor == OTHER else 200)
        for route in (search, calendar):
            result = api(route, actor, 401 if actor is None else 200)
            if actor is not None:
                assert ids(result.json()) == ([] if actor == OTHER else [tid])
        if actor in (None, "key0", "link0", "link1"):
            api(item + "/read", actor, 403 if api.legacy and actor in ("link0", "link1") else 401, method="PUT")
        if actor not in (EDITOR, "link1", "key1"):
            for route, method, data in denied:
                call(api, route, method, data, actor, 401 if actor in (None, "key0") else 403)
    assert versions(db, root) == before
    for actor in ("link1", "key1"):
        new_id = api.create(c, {"title": actor}, actor)
        entry = f"/tasks/{new_id}"
        api(c + "/bulk", actor, 201, data={"tasks": [{"title": "1"}, {"title": "2"}]})
        assert api(entry, actor, data={"title": "Replace"}, method="PUT").json()["title"] == "Replace"
        patch(api, entry, {"title": "Review"}, actor)
        result = api("/tasks/bulk", actor, method="PUT", data=batch([new_id], priority=3))
        assert result.json()["tasks"][0]["priority"] == 3
        duplicate = api(entry + "/duplicate", actor, 201, data={}).json()["duplicated_task"]["id"]
        api(f"/tasks/{duplicate}", actor, 204, method="DELETE")
    for route in revoke.values():
        api(route, code=204, method="DELETE")
    before = versions(db, root)
    for actor in revoke:
        code = 400 if actor.startswith("link") and not api.legacy else 401
        for route in (item, calendar, index):
            api(route, actor, code)
        for route, method, data in denied:
            call(api, route, method, data, actor, code)
    assert versions(db, root) == before
    unread(api, db, tid)
    print("PASS task permissions, scoped keys, links, global and calendar filtering, revocation")


def validate(api, db):
    root, view, middle, *_ = project(api)
    c = root + "/tasks"
    uid = api("/user", EDITOR).json()["id"]
    outsider = api("/user", OTHER).json()["id"]
    one = api(c, code=201, data={"title": "A", "priority": 2, "assignees": [{"id": uid}]}).json()
    tid = one["id"]
    item = f"/tasks/{tid}"
    before = versions(db, root)
    for invalid in [{"unknown": 7}, {"unknown": None}, {"done": "false"}, {"due_date": "2024-02-31"},
                    {"id": "bad"}, {"created_by": {"unknown": 3}}, {"updated": "invalid"},
                    {"comments": 123}, {"positions": [{"id": 3}]}, {"labels": [123]}, {"labels": [{"extra": 7}]},
                    {"assignees": [{"id": uid, "username": 2}]},
                    {"buckets": [{"id": middle, "project_view_id": view["id"], "unknown": 9}]},
                    {"assignees": [{"id": uid, "extra": 1}]}, {"assignees": [[uid]]},
                    {"reminders": [{"relative_to": "due_date", "relative_period": -120, "unknown": True}]}]:
        values = {"title": "No", **invalid}
        api(c, code=422, data=values)
        api(c + "/bulk", code=422, data={"tasks": [{"title": "Rollback"}, values]})
        api(item, code=422, data=values, method="PUT")
        api("/tasks/bulk", code=422, data=dict(task_ids=[tid], fields=["title"], values=values), method="PUT")
    for echo in ([{"title": "Hi", "unknown": 1}], [[]]):
        api("/tasks/bulk", code=422, method="PUT", data={**batch([tid], priority=1), "tasks": echo})
    for route, verb in ((c, "POST"), (c + "/bulk", "POST"), (item, "PUT"), ("/tasks/bulk", "PUT")):
        api(route, code=422, method=verb, data=[{"title": "No"}])
    for body, status in [([uid, uid], 400), ([outsider], 403)]:
        invalid = {"title": "No", "assignees": [{"id": user} for user in body]}
        api(c, code=status, data=invalid)
        api(c + "/bulk", code=status, data={"tasks": [{"title": "Rollback"}, invalid]})
    for payload in [dict(task_ids=[], fields=["priority"]), dict(task_ids=[tid], fields=[]),
                    dict(task_ids=[tid], fields=["unsupported"])]:
        api("/tasks/bulk", method="PUT", code=400, data=payload)
    api("/tasks/bulk", method="PUT", code=404, data=batch([tid, 999999999], priority=1))
    patch(api, item, {"unknown": "No"}, status=422)
    patch(api, item, [change("title", "discard"), change("title", "stale", "test")],
          status=422 if api.legacy else 409)
    for unchanged in ([], {}, {"title": "A"}, [change("title", "A", "test")]):
        patch(api, item, unchanged, status=304)
    assert versions(db, root) == before
    for endpoint in ("/tasks", c, item, c + f"/by-index/{one['index']}"):
        api(endpoint + "?expand=unknown", code=422)
    print("PASS malformed task writes, invalid nested fields, inactive masks, late failures and unchanged PATCH")


def people(api, db):
    root, *_ = project(api)
    c = root + "/tasks"
    uid = api("/user", EDITOR).json()["id"]
    outsider = api("/user", OTHER).json()["id"]
    tid = api.create(c, {"title": "人员", "priority": 2, "description": "早期"})
    item = f"/tasks/{tid}"
    added = patch(api, item, {"assignees": [{"id": uid}], "title": "交接"}).json()
    assert [a["id"] for a in added["assignees"]] == [uid]
    before = versions(db, root)
    patch(api, item, {"assignees": [{"id": uid, "extra": 1}]}, status=422)
    patch(api, item, {"assignees": [{"id": outsider}]}, status=403)
    patch(api, item, [change("title", "discard"), change("assignees/0/id", outsider)], status=403)
    assert versions(db, root) == before
    patch(api, item, [{"op": "remove", "path": "/assignees/0"}])
    patch(api, item, {"description": None, "priority": None})
    current = api(item).json()
    assert not current["assignees"] and current["title"] == "交接"
    assert not current["priority"] and not current["description"]
    print("PASS assignment patch membership, nested removal, denied later change and explicit null resets")


def destinations(api, db):
    root, *_ = project(api)
    c = root + "/tasks"
    uid = api("/user", EDITOR).json()["id"]
    owner = api("/user").json()["id"]
    hidden = api.create("/projects", {"title": "仅限本人"})
    dest = f"/projects/{hidden}"
    for method in ("PATCH", "PUT", "bulk"):
        for member in ("keep", "clear", "owner"):
            tid = api.create(c, {"title": "任务", "assignees": [{"id": uid}]})
            item = f"/tasks/{tid}"
            data = {"project_id": hidden, "title": "迁移"}
            if member != "keep":
                data["assignees"] = [] if member == "clear" else [{"id": owner}]
            elif method == "PUT":
                data["assignees"] = [{"id": uid}]
            before = versions(db, root), versions(db, dest)
            status = 403 if member == "keep" and not api.legacy else 200
            if method == "bulk":
                api("/tasks/bulk", method="PUT", data=batch([tid], **data), code=status)
            else:
                call(api, item, method, data, status=status)
            current = api(item).json()
            assert [a["id"] for a in current["assignees"] or []] == {"keep": [uid], "clear": [], "owner": [owner]}[member]
            if status == 403:
                assert before == (versions(db, root), versions(db, dest))
                assert current["title"] == "任务" and current["project_id"] == int(root.split("/")[-1])
            else:
                assert current["title"] == "迁移" and current["project_id"] == hidden
                api(item, EDITOR, 403)
    print("PASS project transfer by PATCH, PUT and bulk with retained, cleared and replaced assignments")


def interval(root):
    return "/tasks/calendar?" + urlencode({"from": "2026-03-08", "to": "2026-03-09",
        "project_id": int(root.split("/")[-1]), "timezone": "America/New_York", "done": "all"})


def reread(api, db, state):
    root, dest, first, leader, second, assigned, copied, removed, alias = state
    item = f"/tasks/{first}"
    row = api(item, READER).json()
    assert row["title"] == "旧库 · 校准" and row["description"] == "<p>南纬记录</p>"
    assert row["priority"] == -87 and row["percent_done"] == 6.7 and row["hex_color"] == "123ABC"
    assert row["created_by"]["username"] == EDITOR
    assert [a["id"] for a in row["assignees"]] == [assigned]
    assert [a["id"] for a in row["related_tasks"]["copiedto"]] == [copied]
    copy = api(f"/tasks/{copied}").json()
    assert [a["id"] for a in copy["related_tasks"]["copiedfrom"]] == [first]
    assert [a["id"] for a in copy["assignees"]] == [assigned]
    assert not copy["done"] and not copy["is_favorite"]
    assert row["is_favorite"] is False and api(item).json()["is_favorite"]
    assert api(f"/tasks/{leader}").json()["priority"] == 41
    assert api(f"/tasks/{second}").json()["priority"] == 41
    target = api(f"/tasks/{second}").json()
    assert target["project_id"] == int(dest.split("/")[-1])
    redirect = api(alias, READER, 307)
    assert redirect.headers["Location"] == f"/api/v2{dest}/tasks/by-index/{target['index']}?expand=buckets"
    assert api(redirect.headers["Location"].removeprefix("/api/v2"), READER).json()["id"] == second
    api(alias, OTHER, 403)
    assert sql(db, f"SELECT deleted_at IS NOT NULL FROM tasks WHERE id={removed}") == "t"
    for table in ("task_buckets", "task_positions"):
        assert not sql(db, f"SELECT 1 FROM {table} WHERE task_id={removed}")
    assert sql(db, f"SELECT count(*) FROM task_comments WHERE task_id={removed}") == "1"
    assert api(f"/tasks/{removed}", code=None).status_code in (403, 404)
    assert removed not in ids(api(root + "/tasks").json())
    print("PASS exact task content, assignment, private favorite, copy lineage, historical index and soft deletion")


def records(api, db):
    root, view, middle, *_ = project(api)
    c = root + "/tasks"
    uid = api("/user", READER).json()["id"]
    payload = {"title": "初稿", "assignees": [{"id": uid}], "hex_color": "#123ABC", "priority": -87,
               "percent_done": 6.7, "bucket_id": middle, "description": "<p>南纬记录</p>",
               "id": 88888888, "index": 77777777, "project_id": 9, "$schema": "Task"}
    one = api(c, EDITOR, 201, data=payload).json()
    tid = one["id"]
    assert tid != 88888888 and one["index"] != 77777777 and one["project_id"] == int(root.split("/")[-1])
    assert [u["id"] for u in one["assignees"]] == [uid]
    assert one["priority"] == -87 and one["percent_done"] == 6.7 and one["hex_color"] == "123ABC"
    item, index = f"/tasks/{tid}", c + f"/by-index/{one['index']}"
    old_tags = {}
    seen = {}
    for path in (item, index):
        reply = api(path)
        assert reply.json()["id"] == tid
        old_tags[path] = {"If-None-Match": reply.headers["ETag"]}
        seen[path] = reply.json()["updated"]
        assert not api(path, code=304, headers=old_tags[path]).content
        api(path, OTHER, 403, headers=old_tags[path])
    patch(api, item, [change("title", "初稿", "test"), change("title", "复核")], EDITOR)
    for path in (item, index):
        current = api(path)
        assert current.json()["title"] == "复核"
        # .81 derives the tag from the second-precision timestamp and grant.
        same_second = api.legacy and seen[path] == current.json()["updated"]
        result = api(path, headers=old_tags[path], code=304 if same_second else 200)
        if same_second:
            assert not result.content
            print("OBSERVED .81 kept old ETag within a second", "id" if path == item else "by-index")
        else:
            assert result.json()["title"] == "复核"
    full = api(item).json()
    full.update(title="旧库 · 校准", is_favorite=True, hex_color="#123ABC")
    assert api(item, method="PUT", data=full).json()["title"] == "旧库 · 校准"
    search = "?" + urlencode({"q": "南纬记录", "filter": f"id = {tid}"})
    assert ids(api(c + search, READER).json()) == [tid]
    assert ids(api("/tasks" + search, READER).json()) == [tid]
    assert ids(api("/tasks" + search, OTHER).json()) == []
    copied = api(item + "/duplicate", EDITOR, 201, data={}).json()["duplicated_task"]["id"]
    assert copied != tid
    print("PASS route authority, create with assignment, conditional ID/index reads, replacement and scoped search")
    drafts = [{"title": "整日", "all_day": True, "all_day_start": "2026-03-07", "all_day_end": "2026-03-09",
               "project_id": 9, "assignees": [{"id": uid}]},
              {"title": "跨日", "start_date": "2026-03-08T02:00:00Z", "end_date": "2026-03-09T05:00:00Z"},
              {"title": "边界", "due_date": "2026-03-09T04:00:00Z"},
              {"title": "定点", "due_date": "2026-03-08T05:00:00Z", "done": True}]
    rows = api(c + "/bulk", EDITOR, 201, data={"tasks": drafts}).json()["tasks"]
    assert [row["index"] for row in rows] == list(range(rows[0]["index"], rows[0]["index"] + 4))
    assert [row["title"] for row in rows] == [draft["title"] for draft in drafts]
    assert [u["id"] for u in rows[0]["assignees"]] == [uid]
    leader, overlap, second, removed = [row["id"] for row in rows]
    day = interval(root)
    page = api(day, READER).json()
    assert ids(page) == [leader, overlap, removed]
    assert page["days"][0]["start_at"] == "2026-03-08T05:00:00Z"
    assert page["days"][0]["end_at"] == "2026-03-09T04:00:00Z"
    assert ids(api(day + "&per_page=2&page=2", READER).json()) == [removed]
    assert ids(api(day.replace("done=all", "done=open")).json()) == [leader, overlap]
    assert not ids(api(day, OTHER).json())
    api(day.replace("done=all", "done=invalid"), code=422)
    api(day.replace("America%2FNew_York", "No%2FSuch"), code=400)
    print("PASS bulk creation, civil days, 23-hour DST window, overlap, half-open endpoints and calendar pagination")
    dest = "/projects/" + str(api.create("/projects", {"title": "投递", "parent_project_id": 9}))
    alias = c + f"/by-index/{rows[2]['index']}?expand=buckets"
    api(f"/tasks/{second}", method="PUT", data={"title": "移交", "project_id": int(dest.split("/")[-1])})
    payload = batch([second, leader, second], priority=41)
    payload["values"]["done"] = True
    out = api("/tasks/bulk", EDITOR, method="PUT", data=payload).json()["tasks"]
    assert [t["id"] for t in out] == [second, leader] and not any(t["done"] for t in out)
    assert [u["id"] for u in api(f"/tasks/{leader}").json()["assignees"]] == [uid]
    dead = f"/tasks/{removed}"
    if api.legacy:
        def comment(path, data, who, status):
            return api(path, who, status, data=data)
        legacy_comment(db, comment, OWNER, int(root.split("/")[-1]), removed)
    else:
        api(dead + "/comments", code=201, data={"comment": "保留历史"})
    api(dead, EDITOR, 204, method="DELETE")
    assert ids(api(day).json()) == [leader, overlap]
    state = root, dest, tid, leader, second, uid, copied, removed, alias
    reread(api, db, state)
    return state


@contextmanager
def reject_commit(db, table):
    # sql() accepts only private databases created in this process.
    assert table in {"tasks", "task_assignees", "task_relations", "task_unread_statuses"}
    sql(db, f"""CREATE FUNCTION reject_task() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$;
             CREATE CONSTRAINT TRIGGER reject_task AFTER INSERT OR UPDATE OR DELETE ON {table}
             DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_task()""")
    try:
        yield
    finally:
        sql(db, f"DROP TRIGGER reject_task ON {table}; DROP FUNCTION reject_task()")


def rollback(api, db):
    root, *_ = project(api)
    c = root + "/tasks"
    first, second = [api.create(c, {"title": name}) for name in ("任务 A", "任务 B")]
    item = f"/tasks/{first}"
    user = api("/user").json()["id"]
    editor = api("/user", EDITOR).json()["id"]
    sql(db, f"INSERT INTO task_unread_statuses(task_id,user_id) VALUES ({first},{user}) ON CONFLICT DO NOTHING")
    hidden = "/projects/" + str(api.create("/projects", {"title": "仅限本人"}))
    secret = api.create(hidden + "/tasks", {"title": "私有"})
    before, other = versions(db, root), versions(db, hidden)
    for ids in ([first, secret], [secret, first]):
        api("/tasks/bulk", EDITOR, 403, method="PUT", data=batch(ids, priority=4))
    api("/tasks/bulk", EDITOR, 403, method="PUT", data=batch([first], project_id=int(hidden.split("/")[-1])))
    # Supplied destinations need a write grant even with an unrelated field mask.
    api("/tasks/bulk", EDITOR, 403, method="PUT",
        data={"task_ids": [first], "fields": ["priority"],
              "values": {"priority": 2, "project_id": int(hidden.split("/")[-1])}})
    assert versions(db, root) == before and versions(db, hidden) == other
    print("PASS mixed access in both input orders and unauthorized destination left both projects intact")

    assigned = {"title": "不应保存", "assignees": [{"id": editor}], "is_favorite": True}
    cases = {"task_assignees": [(c, "POST", assigned), (c + "/bulk", "POST", {"tasks": [{"title": "Rollback"}, assigned]}),
                                 (item, "PATCH", assigned)],
             "tasks": [(item, "PATCH", {"done": True}), (item, "PUT", assigned),
                       ("/tasks/bulk", "PUT", batch([first, second], priority=5)), (item, "DELETE", None)],
             "task_relations": [(item + "/duplicate", "POST", {})],
             "task_unread_statuses": [(item + "/read", "PUT", None)]}
    for table, rows in cases.items():
        with reject_commit(db, table):
            for route, verb, data in rows:
                call(api, route, verb, data, status=500)
                assert before == versions(db, root), (table, route, verb)
    assert api(item + "?expand=is_unread").json()["is_unread"]
    assert not api(item).json()["done"]
    assert api.create(c, {"title": "Next"}) > second
    assert api(c + "/by-index/3").json()["title"] == "Next"
    print("PASS nine failures at commit, unchanged rows, completion, unread and next project index")


def deadlocks(db):
    return int(sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"))


def contend(api, peer, db):
    root, *_ = project(api)
    c = root + "/tasks"

    def add(side, who):
        drafts = [{"title": who + str(n)} for n in range(8)]
        return side(c + "/bulk", who, 201, data={"tasks": drafts}).json()["tasks"]

    with ThreadPoolExecutor(2) as pool:
        a, b = compete(pool, lambda: add(api, OWNER), lambda: add(peer, EDITOR))
        indexes = [[x["index"] for x in group] for group in (a, b)]
        assert sorted(indexes) == [list(range(1, 9)), list(range(9, 17))]
        tasks = [x["id"] for x in a + b]
        assert len(set(tasks)) == 16

        def reorder(side, who, task_ids, priority):
            return side("/tasks/bulk", who, method="PUT", data=batch(task_ids, priority=priority))
        compete(pool, lambda: reorder(api, OWNER, tasks, 55),
                lambda: reorder(peer, EDITOR, tasks[::-1], -22))
        rows = api(c).json()["items"]
        assert {t["id"] for t in rows} == set(tasks)
        assert {t["priority"] for t in rows} in ({55}, {-22})
        item = f"/tasks/{tasks[0]}"
        rev = api(item).json()
        stale = {"X-Astering-Task-Updated": rev["updated"]}

        def write(side, who):
            return patch(side, item, [change("title", rev["title"], "test"), change("title", who)], who, None)
        left, right = compete(pool, lambda: write(api, OWNER), lambda: write(peer, EDITOR))
        assert sorted([left.status_code, right.status_code]) == [200, 409]
        winner = OWNER if left.status_code == 200 else EDITOR
        assert api(item).json()["title"] == winner
        before = versions(db, root)
        peer(item + "/duplicate", code=409, method="POST", headers=stale)
        peer(item, code=409, method="DELETE", headers=stale)
        assert before == versions(db, root)
        assert deadlocks(db) == 0
    print("PASS two workers, contiguous batches, reverse writes, one conditional winner and stale copy/delete")


def exercise(api, db):
    validate(api, db)
    people(api, db)
    destinations(api, db)
    access(api, db)
    rollback(api, db)
    return records(api, db)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("a") as source, database("b") as db:
        root = Path(work)
        pg = root / "dump"
        restore(source, pg, dump("reference", pg))
        pg.unlink()
        original = root / "original"
        original.mkdir()
        with old(source, original) as url:
            first = exercise(login(url, True), source)
        # PostgreSQL deadlock counts belong to the database, not the current
        # client. Preserve all .81 writes, but measure its workers separately.
        print("Closed .81 database deadlocks", deadlocks(source), flush=True)
        files = root / "files"
        transfer(source, original, db, files, pg)
        assert deadlocks(db) == 0
        with new(db, files) as url, new(db, files) as peer_url:
            api = login(url)
            reread(api, db, first)
            second = exercise(api, db)
            contend(api, Side(peer_url, api.headers, False), db)
        # Recheck after both pools have closed and reported their final stats.
        count = deadlocks(db)
        print("Closed Rust database deadlocks", count, flush=True)
        assert count == 0
        with old(db, files) as url:
            api = login(url, True)
            reread(api, db, first)
            reread(api, db, second)
            print("PASS .81 downgrade and both generations of task records")


if __name__ == "__main__":
    main()
