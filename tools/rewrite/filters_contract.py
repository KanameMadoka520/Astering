"""Saved-filter SDK-093..097 on one disposable .81 copy and two Rust processes."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
import subprocess as sp

from attachment_contention import wait_for_pair
from restore import candidate_binary, created, psql, verify_lab
from teams_contract import pair, Side, OWNER, EDITOR, READER, OTHER
from traffic_http import BIN, candidate, sql

MERGE = {"Content-Type": "application/merge-patch+json"}
OPS = {"Content-Type": "application/json-patch+json"}
FILTERS = "/filters"


def rule(expression):
    return {"filter": expression, "sort_by": ["id"], "order_by": ["desc"],
            "s": "", "filter_include_nulls": False}


def fields(expression):
    return {"title": "访问范围 · 北岸", "description": "<p>第一段</p>",
            "is_favorite": True, "filters": rule(expression)}


def snapshot(db):
    # xmin and ctid detect even a same-value replacement. Exclude real-project
    # placements, which .81 may update asynchronously after unrelated writes.
    return sql(db, """WITH v AS (SELECT id FROM project_views WHERE project_id < -1)
        SELECT
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM saved_filters),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM project_views WHERE project_id < -1),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM buckets WHERE project_view_id IN (SELECT id FROM v)),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM task_positions WHERE project_view_id IN (SELECT id FROM v)),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM task_buckets WHERE project_view_id IN (SELECT id FROM v))""")


def unchanged(db, side, path):
    before = snapshot(db)
    doc = side(path).json()
    for change in ([], [{"op": "test", "path": "/updated", "value": doc["updated"]}],
                   [{"op": "replace", "path": "/title", "value": doc["title"]}],
                   {}, {"filters": {"s": ""}}):
        response = side(path, code=304, method="PATCH", data=change,
                        headers=OPS if isinstance(change, list) else MERGE)
        assert not response.content
    assert snapshot(db) == before
    print("PASS 096 empty, test-only and no-op edits return 304 with no row versions changed")


def invalid(db, side, path, body):
    before = snapshot(db)
    for wrong in (None, {}, {"sort_by": None, "order_by": None}, {"filter": ""},
                  {"filter_include_nulls": False}, ["", None, None, "id = 3", False],
                  {"s": []}, {"extra": "unknown"}, {"filter": {"filter": "id = 3"}}):
        for verb, route in (("PUT", path), ("POST", FILTERS)):
            side(route, code=422, method=verb, data={**body, "filters": wrong})
    for wrong in ([], ["x", "", body["filters"], False], {"title": "missing"},
                  {**body, "title": ""}, {**body, "title": "星" * 251}, {**body, "extra": 1}):
        side(FILTERS, code=422, data=wrong)
        side(path, code=422, method="PUT", data=wrong)
    for text, error in (("unknown = yes", 4016), (" ", 4024)):
        response = side(FILTERS, code=400, data={**body, "filters": {"filter": text}})
        assert response.json().get("code") == error
    change = {"op": "replace", "path": "/title", "value": "不得写入"}
    for last, status in [({"op": "test", "path": "/title", "value": "old"}, 422 if side.legacy else 409),
                         ({"op": "replace", "path": "/filters/filter", "value": "unknown = 1"}, 400),
                         ({"op": "replace", "path": "/filters", "value": []}, 422)]:
        side(path, code=status, method="PATCH", data=[change, last], headers=OPS)
    side(path, code=422, method="PATCH", data={"filters": None}, headers=MERGE)
    if not side.legacy:
        for wrong in ({"sort_by": [None]}, {"sort_by": ["unknown"]}, {"order_by": ["wrong"]},
                      {"s": "\0"}, {"s": "x"*4097}):
            side(path, code=422, method="PATCH", data={"filters": wrong}, headers=MERGE)
        for wrong in ({"id": 2}, {"owner": {"id": 2}}, {"max_permission": 0}):
            side(path, code=422, method="PATCH", data=wrong, headers=MERGE)
        for wrong in ([{**change, "path": "/owner/id", "value": 2}],
                      [{"op": "copy", "from": "", "path": "/title"}], [change]*65):
            side(path, code=422, method="PATCH", data=wrong, headers=OPS)
        side(path, code=422, method="PATCH", data=[change], headers=MERGE)
        side(path, code=422, method="PATCH", data={"title": "wrong"}, headers=OPS)
    assert snapshot(db) == before
    print("PASS 093 096 097 malformed roots, nested rules, empty collections, atomic late failure")


def projected(side, pid, expected):
    project = f"/projects/{pid}"
    item = side(project).json()
    assert item["id"] == pid and "filters" not in item and item["max_permission"] == 2
    for field in ("identifier", "hex_color", "background_blur_hash"):
        assert item[field] == ""
    assert item["position"] == 0 and item["completed_at"] == "0001-01-01T00:00:00Z"
    assert item["background_information"] is None and not item["is_completed"]
    views = side(project + "/views").json()["items"]
    assert [v["view_kind"] for v in views] == ["list", "gantt", "table", "kanban"]
    assert {v["id"] for v in views} == {v["id"] for v in item["views"]}

    def rows(path):
        result = side(path).json()
        return [r["id"] for r in result["items"]]

    assert rows(project + "/tasks") == sorted(expected, reverse=True)
    for v in views:
        route = project + "/views/" + str(v["id"])
        assert side(route).json()["max_permission"] == 2
        assert sorted(rows(route + "/tasks")) == sorted(expected)
        if v["view_kind"] == "kanban":
            lanes = side(route + "/buckets/tasks").json()["items"]
            tasks = [t["id"] for lane in lanes for t in (lane.get("tasks") or [])]
            assert sorted(tasks) == sorted(expected), (side.legacy, tasks, expected)
    return views


def denied(db, side, path, pid, views, body):
    project = f"/projects/{pid}"
    before = snapshot(db)
    etag = side(path).headers["ETag"]
    for actor in (READER, EDITOR, OTHER, None):
        status = 403 if actor else 401
        if not actor:
            side(FILTERS, actor, 401, data=body)
        for verb, value in (("GET", None), ("PUT", body), ("PATCH", {"title": "wrong"}), ("DELETE", None)):
            r = side(path, actor, status, method=verb, data=value,
                     headers={"If-None-Match": etag, **(MERGE if verb == "PATCH" else {})})
            if actor:
                assert not r.json().get("code")
            assert body["title"] not in r.text and "ETag" not in r.headers
        if actor:
            assert pid not in [p["id"] for p in side("/projects", actor).json()["items"]]
            for suffix in ("", "/tasks", "/views"):
                side(project + suffix, actor, status)
            for view in views:
                route = project + "/views/" + str(view["id"])
                side(route, actor, 403)
                side(route + "/tasks", actor, 403)
                if view["view_kind"] == "kanban":
                    side(route + "/buckets/tasks", actor, 403)
    assert snapshot(db) == before
    print("PASS 093..097 three authenticated nonowners and anonymous requests rejected before validators")


def count_views(db, pid, views):
    ids = [row["id"] for row in views]
    assert len(ids) == 4 and all(type(x) is int and x > 0 for x in ids)
    group = "(" + ",".join(map(str, ids)) + ")"
    return sql(db, f"""SELECT
        (SELECT count(*) FROM saved_filters WHERE id={-1-pid}),
        (SELECT count(*) FROM project_views WHERE project_id={pid}),
        (SELECT count(*) FROM buckets WHERE project_view_id IN {group}),
        (SELECT count(*) FROM task_positions WHERE project_view_id IN {group}),
        (SELECT count(*) FROM task_buckets WHERE project_view_id IN {group})""")


def exercise(db, side, peer):
    print("ENTER", ".81" if side.legacy else "Rust")
    source = side.create("/projects", {"title": "Annotated"})
    source_path = f"/projects/{source}"
    for who, role in [(READER, 0), (EDITOR, 1)]:
        side(source_path + "/users", code=201, data={"username": who, "permission": role})
    a, b = [side.create(source_path + "/tasks", {"title": name}) for name in ("North", "South")]
    shared = side.create("/projects", {"title": "Shared"}, OTHER)
    share = f"/projects/{shared}/users"
    c = side.create(f"/projects/{shared}/tasks", {"title": "East"}, OTHER)
    side(share, OTHER, 201, data={"username": OWNER, "permission": 0})
    private = side.create("/projects", {"title": "Private"}, READER)
    secret = side.create(f"/projects/{private}/tasks", {"title": "Hidden"}, READER)
    body = fields(f"id = {a}")
    owner = side("/user").json()["id"]
    fid = side.create(FILTERS, {**body, "id": 456789, "owner": {"id": side("/user", EDITOR).json()["id"]}})
    path, pid = f"/filters/{fid}", -1-fid
    assert fid != 456789 and sql(db, f"SELECT owner_id FROM saved_filters WHERE id={fid}") == str(owner)
    for host in (peer, side):
        reply = host(path)
        doc = reply.json()
        assert doc["max_permission"] == 2 and doc["owner"]["id"] == owner
        assert doc["filters"] == body["filters"] and doc["title"] == body["title"]
        assert not host(path, code=304, headers={"If-None-Match": reply.headers["ETag"]}).content
        views = projected(host, pid, [a])
    assert count_views(db, pid, views) == "1|4|3|4|1"
    denied(db, side, path, pid, views, body)
    unchanged(db, side, path)
    invalid(db, side, path, body)
    expression = " || ".join(f"id = {n}" for n in (a, b, c, secret))
    both = {"filters": {"filter": expression}, "title": "界"*250}
    edited = side(path, method="PATCH", data=both, headers=MERGE).json()
    assert edited["owner"]["id"] == owner and edited["filters"] == rule(expression)
    assert edited["description"] == body["description"] and edited["is_favorite"]
    after = peer(path).json()
    assert after["title"] == both["title"] and after["filters"] == rule(expression)
    for host in (side, peer):
        projected(host, pid, [a, b, c])
        order = host(f"/projects/{pid}/tasks?sort_by=priority&order_by=asc").json()
        assert [x["id"] for x in order["items"]] == [c, b, a]
    # The hidden task must not be assigned even a private cached position.
    assert sql(db, f"""SELECT count(*) FROM task_positions t JOIN project_views p ON p.id=t.project_view_id
                       WHERE p.project_id={pid} AND t.task_id={secret}""") == "0"
    side(share+"/"+OWNER, OTHER, 204, method="DELETE")
    for host in (side, peer):
        projected(host, pid, [a, b])
    side(share, OTHER, 201, data={"username": OWNER, "permission": 0})
    for host in (peer, side):
        projected(host, pid, [a, b, c])
    print("PASS 093 095 096 four views, saved tie-breaks, private task and immediate grant loss/recovery")
    ops = [{"op": "test", "path": "/title", "value": both["title"]},
           {"op": "replace", "path": "/title", "value": "Revised"},
           {"op": "replace", "path": "/filters/order_by/0", "value": "asc"}]
    edited = side(path, method="PATCH", data=ops, headers=OPS).json()
    assert edited["owner"]["id"] == owner and edited["filters"]["order_by"] == ["asc"]
    assert [x["id"] for x in peer(f"/projects/{pid}/tasks").json()["items"]] == [a, b, c]
    replacement = {"title": "Full replacement", "filters": rule(f"id = {b}"), "id": fid+1}
    side(path, method="PUT", data=replacement)
    after = peer(path).json()
    assert after["id"] == fid and after["owner"]["id"] == owner
    assert after["title"] == replacement["title"] and after["filters"] == replacement["filters"]
    assert after["description"] == "" and not after["is_favorite"]
    projected(peer, pid, [b])
    print("PASS 096 097 nested JSON Patch, authoritative URL and full replacement clears omitted optionals")
    # Compare values and row versions of source projects, tasks and placements.
    def originals():
        return sql(db, f"""SELECT
            (SELECT array_agg(row(xmin::text,id) ORDER BY id) FROM projects WHERE id IN ({source},{shared},{private})),
            (SELECT array_agg(row(xmin::text,id) ORDER BY id) FROM tasks WHERE id IN ({a},{b},{c},{secret})),
            (SELECT array_agg(row(t.xmin::text,t.ctid) ORDER BY t.ctid) FROM task_positions t JOIN project_views v
               ON v.id=t.project_view_id WHERE v.project_id IN ({source},{shared},{private})),
            (SELECT array_agg(row(t.xmin::text,t.ctid) ORDER BY t.ctid) FROM task_buckets t JOIN project_views v
               ON v.id=t.project_view_id WHERE v.project_id IN ({source},{shared},{private}))""")
    before = originals()
    counts = count_views(db, pid, views)
    assert not side(path, code=204, method="DELETE").content
    assert originals() == before
    expected = "0" + counts[1:] if side.legacy else "0|0|0|0|0"
    assert count_views(db, pid, views) == expected
    for host in (side, peer):
        for route in (path, f"/projects/{pid}", f"/projects/{pid}/tasks", f"/projects/{pid}/views"):
            assert host(route, code=404).json()["code"] == 11001
        for verb, value in (("PUT", body), ("PATCH", {"title": "missing"}), ("DELETE", None)):
            assert host(path, code=404, method=verb, data=value).json()["code"] == 11001
    print("PASS 094 delete, source versions intact, remaining filter/views/buckets/positions/links", expected)
    return a, b


@contextmanager
def hold_filter(db, fid):
    assert db in created and type(fid) is int and fid > 0
    with sp.Popen([*psql, db], stdin=sp.PIPE, stdout=sp.PIPE, text=True) as pg:
        try:
            pg.stdin.write(f"""BEGIN;
                SET LOCAL statement_timeout='5s';
                SET LOCAL idle_in_transaction_session_timeout='15s';
                SELECT pg_backend_pid() FROM saved_filters WHERE id={fid} FOR UPDATE;
            """)
            pg.stdin.flush()
            pid = int(pg.stdout.readline())
            assert pid > 0
            yield pid
        finally:
            pg.stdin.close()
            assert pg.wait(timeout=10) == 0


def revisions(db, files, go, rust, a, b):
    body = fields(f"id = {a}")
    fid = go.create(FILTERS, body)
    path = f"/filters/{fid}"
    first = rust(path)
    etag, stamp = first.headers["ETag"], first.json()["updated"]
    assert rust(path, headers={"If-Match": etag}).json()["title"] == body["title"]
    rust(path, method="PATCH", data={"title": "current"}, headers={**MERGE, "If-Match": etag})
    current = rust(path)
    assert current.headers["ETag"] != etag and current.json()["updated"] != stamp
    before = snapshot(db)
    for verb, data in [("PUT", body), ("PATCH", {"title": "stale"}), ("DELETE", None)]:
        for hdr, status in [({"If-Match": etag}, 412),
                            ({"If-Match": "W/" + current.headers["ETag"]}, 412),
                            ({"If-None-Match": current.headers["ETag"]}, 412),
                            ({"X-Astering-Filter-Updated": stamp}, 409)]:
            rust(path, code=status, method=verb, data=data,
                 headers={**hdr, **(MERGE if verb == "PATCH" else {})})
    assert snapshot(db) == before
    print("PASS 094 096 097 stale revision, weak If-Match, current If-None-Match and update header")
    md = rust(path + "?format=markdown")
    tag = md.headers["ETag"]
    assert tag.startswith('"md1-') and tag != current.headers["ETag"]
    headers = {**MERGE, "X-Vikunja-Format": "markdown"}
    change = {"description": "**Window**"}
    rust(path, code=412, method="PATCH", data=change, headers={**headers, "If-Match": current.headers["ETag"]})
    rust(path, code=412, method="PATCH", data=change, headers={**MERGE, "If-Match": tag})
    assert snapshot(db) == before
    rust(path, method="PATCH", data=change, headers={**headers, "If-Match": tag})
    assert "<strong>Window</strong>" in go(path).json()["description"]
    assert rust(path + "?format=markdown").json()["description"] == change["description"]
    print("PASS 095 096 HTML and Markdown preconditions stay separate and .81 reads the authorized write")
    with candidate(db, files) as base, ThreadPoolExecutor(max_workers=2) as pool:
        right = Side(base + "/api", rust.headers, False)
        for marker in ("etag", "updated", "remove"):
            current = rust(path)
            callbacks = []
            for side, title in ((rust, "West"), (right, "East")):
                delete = marker == "remove" and side is right
                edits = [{"op": "test", "path": "/updated", "value": current.json()["updated"]},
                         {"op": "replace", "path": "/title", "value": marker+title}]
                hdr = {} if marker == "updated" else {"If-Match": current.headers["ETag"]}
                callbacks.append((side, {"code": None, "method": "DELETE" if delete else "PATCH",
                                         "data": None if delete else edits, "headers": {**OPS, **hdr}}))
            with hold_filter(db, fid) as blocker:
                # A non-owner must not queue behind this unrelated row lock.
                denied = pool.submit(rust, path, OTHER, 403, method="PUT", data=body)
                assert denied.result(timeout=5).status_code == 403
                jobs = [pool.submit(side, path, **params) for side, params in callbacks]
                wait_for_pair(db, blocker, jobs)
            replies = [job.result() for job in jobs]
            statuses = sorted(r.status_code for r in replies)
            if marker == "remove" and statuses == [204, 404]:
                assert go(path, code=404).json()["code"] == 11001
            else:
                assert statuses == [200, 409 if marker == "updated" else 412], statuses
                win = next(r.json() for r in replies if r.status_code == 200)
                assert win["title"] == go(path).json()["title"] == rust(path).json()["title"]
    assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
    print("PASS 094 096 three SQL-gated two-process races, one winner, unblocked denial, .81 reread, zero deadlocks")
    # Reject at COMMIT, after placement changes and deletions have run.
    fid = rust.create(FILTERS, body)
    path = f"/filters/{fid}"
    before = snapshot(db)
    sql(db, """CREATE FUNCTION reject_filter() RETURNS trigger LANGUAGE plpgsql AS $$
                 BEGIN RAISE EXCEPTION 'intentional filter commit rejection'; END;
               $$;
               CREATE CONSTRAINT TRIGGER reject_filter AFTER INSERT OR UPDATE OR DELETE ON saved_filters
               DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE PROCEDURE reject_filter()""")
    try:
        rust(FILTERS, code=500, data=body)
        rust(path, code=500, method="PUT", data=fields(f"id = {b}"))
        rust(path, code=500, method="PATCH", data={"title": "rejected"}, headers=MERGE)
        rust(path, code=500, method="DELETE")
    finally:
        sql(db, "DROP TRIGGER reject_filter ON saved_filters; DROP FUNCTION reject_filter()")
    assert snapshot(db) == before and go(path).json()["title"] == body["title"]
    print("PASS 093 094 096 097 commit rollback across filter, views, buckets, positions and links")


def credentials(db, go, rust, a):
    body = fields(f"id = {a}")
    source = rust(f"/tasks/{a}").json()["project_id"]
    share = rust(f"/projects/{source}/shares", code=201, data={"name": "Filter access", "permission": 1}).json()
    token = rust(f"/shares/{share['hash']}/auth", None, data={}).json()["token"]
    expiry = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    for grant in (None, "read_one", "update", "create", "delete"):
        if grant:
            key = rust("/tokens", code=201, data={"title": "Synthetic", "permissions": {"filters": [grant]},
                                                  "expires_at": expiry}).json()
            token = key["token"]
        for host in (go, rust):
            only = Side(host.base, {"credential": "Bearer " + token}, host.legacy)
            fid = rust.create(FILTERS, body)
            path = f"/filters/{fid}"
            for verb, needed, data in [("GET", "read_one", None), ("PATCH", "update", {"title": "Changed"}),
                                       ("PUT", "update", body), ("POST", "create", body), ("DELETE", "delete", None)]:
                route = FILTERS if verb == "POST" else path
                expected = {"POST": 201, "DELETE": 204}.get(verb, 200) if needed == grant else 401
                if not grant:
                    expected = 403 if verb == "POST" else 412
                reply = only(route, "credential", expected, method=verb, data=data,
                             headers=MERGE if verb == "PATCH" else {})
                if expected == 412:
                    assert reply.json()["code"] == 11002
                if expected == 401:
                    assert reply.json()["code"] == 11
                if expected == 201:
                    assert go(f"/filters/{reply.json()['id']}").json()["owner"]["username"] == OWNER
            if grant != "delete":
                assert go(path).json()["title"] == body["title"]
        if grant:
            rust(f"/tokens/{key['id']}", code=204, method="DELETE")
            # Exercise the actual revoked grant on a still-existing record.
            target = f"/filters/{rust.create(FILTERS, body)}"
            verb, route, payload = {
                "read_one": ("GET", target, None), "update": ("PUT", target, body),
                "create": ("POST", FILTERS, body), "delete": ("DELETE", target, None),
            }[grant]
            for host in (go, rust):
                Side(host.base, only.headers, host.legacy)(route, "credential", 401, method=verb, data=payload)
    assert sql(db, f"SELECT count(*) FROM saved_filters WHERE owner_id<=0") == "0"
    print("PASS 093..097 50 credential checks, project links, individual API grants and revocation")


def main():
    os.umask(0o077)
    assert BIN == candidate_binary() and BIN.is_file()
    verify_lab()
    with pair(False) as (db, files, go, rust):
        exercise(db, go, rust)
        a, b = exercise(db, rust, go)
        revisions(db, files, go, rust, a, b)
        credentials(db, go, rust, a)


if __name__ == "__main__":
    main()
