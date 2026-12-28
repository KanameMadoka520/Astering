"""SDK-199..213 and 268 on a temporary synthetic .81 database with two local Rust workers."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from automation_contract import login
from filters_contract import fields
from record_contention import compete
from restore import database, dump, new, old, restore, verify_lab
from routine_contract import change, patch, project, task
from teams_contract import OWNER, READER, EDITOR, OTHER, Side
from traffic_http import sql


def ids(page):
    return [int(item["id"]) for item in page["items"]]


def lane_tasks(api, buckets):
    return {row["id"]: [t["id"] for t in row.get("tasks") or []]
            for row in api(buckets + "/tasks?per_page=50").json()["items"]}


def snapshot(db, root):
    # Both task facts and every view association must survive a failed operation.
    pid = int(root.split("/")[2])
    return sql(db, f"""WITH v AS (SELECT id FROM project_views WHERE project_id={pid})
         SELECT (SELECT array_agg(row(xmin::text,ctid) ORDER BY id) FROM tasks WHERE project_id={pid}),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY id) FROM project_views WHERE project_id={pid}),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY id) FROM buckets WHERE project_view_id IN (SELECT id FROM v)),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM task_buckets WHERE project_view_id IN (SELECT id FROM v)),
         (SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM task_positions WHERE project_view_id IN (SELECT id FROM v))""")


def removed(db, view):
    assert isinstance(view, int)
    for table in ("task_buckets", "task_positions", "buckets"):
        assert not sql(db, f"SELECT 1 FROM {table} WHERE project_view_id={view} LIMIT 1")


def layouts(api, db, root, tasks):
    views = root + "/views"
    listing = api.create(views, {"title": "Project search", "view_kind": "list"})
    route = views + "/" + str(listing)
    assert not api(route + "/buckets").json()["items"]
    api(route + "/buckets/tasks", code=400)
    rule = {"s": "Task", "sort_by": ["id"], "order_by": ["desc"], "filter": "done = false",
            "filter_include_nulls": False}
    patch(api, route, {"filter": rule})
    patch(api, route, {"filter": {"s": "Task 1"}})
    assert api(route).json()["filter"] == dict(rule, s="Task 1")
    assert ids(api(route + "/tasks").json()) == [tasks[1]]
    # A search view cannot silently become eligible for manual ordering.
    api(route + "/task-order", code=400)
    patch(api, route, [change("filter/s", "Task 2"), change("filter/order_by/0", "asc")])
    assert ids(api(route + "/tasks").json()) == [tasks[2]]
    assert api(route).json()["filter"] == dict(rule, s="Task 2", order_by=["asc"])
    patch(api, route, {"filter": {"s": "Task 2"}}, status=304)
    patch(api, route, [], status=304)
    spec = dict(title="分组", view_kind="kanban", bucket_configuration_mode="filter", bucket_configuration=[
        dict(title="A", filter={"filter": f"id = {tasks[0]}"}),
        dict(title="B", filter={"filter": f"id = {tasks[1]}"})])
    computed = views + "/" + str(api.create(views, spec))
    assert not api(computed + "/buckets").json()["items"]
    patch(api, computed, [change("bucket_configuration/0/title", "第三张"),
                          change("bucket_configuration/0/filter/filter", f"id = {tasks[2]}")])
    groups = api(computed + "/buckets/tasks", READER).json()["items"]
    assert [g["title"] for g in groups] == ["第三张", "B"]
    assert [[t["id"] for t in g["tasks"]] for g in groups] == [[tasks[2]], [tasks[1]]]
    before = snapshot(db, root)
    patch(api, computed, [change("title", "discard"), change("bucket_configuration/5/title", "missing")], status=422)
    patch(api, route, {"filter": {"unknown": True}}, status=422)
    assert before == snapshot(db, root)
    print("PASS nested merge and JSON Patch, filter membership, computed buckets and atomic late failure")
    return route, computed


def schemas(api, db, root, board, listing, tasks):
    views = root + "/views"
    buckets = board + "/buckets"
    lane = api(buckets).json()["items"][1]
    end = buckets + "/" + str(lane["id"])
    order = listing + "/task-order"
    page = api(order).json()
    seq = ids(page)
    req = dict(task_ids=[seq[-1]], before_task_id=seq[0], order_version=page["order_version"])
    pos = "/tasks/" + str(tasks[0]) + "/position"
    before = snapshot(db, root)
    for route, verb, data in [
        (views, "POST", {"title": "new", "view_kind": "table"}),
        (listing, "PUT", {"title": "other", "view_kind": "list"}),
        (buckets, "POST", {"title": "more"}), (end, "PUT", {"title": "other"}),
        (end + "/tasks", "PUT", {"task_id": tasks[0]}), (order, "POST", req),
        (pos, "PUT", {"project_view_id": int(listing.split("/")[-1]), "position": 123.5}),
    ]:
        for bad in ([*data.values()], {**data, "unknown": 1}):
            api(route, method=verb, data=bad, code=422)
    for bad in ({"filter": {"extra": True}}, {"filter": []},
                {"bucket_configuration": [{"filter": {}, "other": 1}]}, {"bucket_configuration": [[]]}):
        api(views, code=422, data={"title": "no", "view_kind": "list", **bad})
    api(order + "?bucket_id=-1", code=422)
    api(order + "?page=10000001", code=422)
    api(order, code=400, data=dict(req, task_ids=[seq[-1], seq[-1]]))
    api(order, code=409, data=dict(req, before_task_id=seq[1]))
    assert before == snapshot(db, root)
    print("PASS malformed writes on seven routes, invalid anchors and unchanged task, view, lane and position versions")


def reorder(api, listing, tasks, other):
    order = listing + "/task-order"
    v = int(listing.split("/")[-1])
    seq = ids(api(order).json())
    pos = f"/tasks/{seq[-1]}/position"
    api(pos, code=403, method="PUT", data={"project_view_id": other["id"], "position": 10})
    repaired = api(pos, EDITOR, method="PUT",
                   data={"task_id": seq[0], "project_view_id": v, "position": 0}).json()
    assert repaired["task_id"] == seq[-1] and repaired["position"] == 2**32 / len(tasks)
    fresh = api(order).json()
    moved = ids(fresh)
    assert moved == seq[-1:] + seq[:-1]
    params = dict(task_ids=moved[-2:][::-1], before_task_id=moved[0], after_task_id=0,
                  order_version=fresh["order_version"])
    result = api(order, EDITOR, data=params).json()
    assert result["manual_order_saved"] and result["verified"]
    api(order, code=409, data=params)
    final = api(order, READER).json()
    assert final["order_version"] == result["order_version"] and ids(final) == moved[-2:][::-1] + moved[:-2]
    assert set(ids(final)) == set(tasks)
    print("PASS dense position repair, full-scope version, two-task reorder and stale replay")
    return order, ids(final), final["order_version"]


def columns(api, db, root, board, tasks):
    buckets = board + "/buckets"
    lane = api(buckets, EDITOR, 201, data={"title": "临时", "limit": 1}).json()
    target = buckets + "/" + str(lane["id"])
    assert lane["position"] == lane["id"] * 65536
    row = api(target, EDITOR, method="PUT", data={"title": "临时二", "limit": 1, "position": 33}).json()
    assert row["limit"] == 1 and row["position"] == 33
    api(target + "/tasks", EDITOR, method="PUT", data={"task_id": tasks[1]})
    assert lane_tasks(api, buckets)[lane["id"]] == [tasks[1]]
    before = snapshot(db, root)
    api(target + "/tasks", EDITOR, 412, method="PUT", data={"task_id": tasks[2]})
    assert before == snapshot(db, root)
    renamed = api(target, method="PUT", data={"title": "名称"}).json()
    # Rust keeps omitted fields to avoid accidentally dropping a WIP limit.
    assert (renamed["position"], renamed["limit"]) == ((0, 0) if api.legacy else (33, 1))
    zeroed = api(target, method="PUT", data={"title": "名称", "position": 0, "limit": 0}).json()
    assert zeroed["position"] == zeroed["limit"] == 0
    api(target, EDITOR, 204, method="DELETE")
    lanes = lane_tasks(api, buckets)
    assert lane["id"] not in lanes and tasks[1] in lanes[api(board).json()["default_bucket_id"]]
    assert not api(f"/tasks/{tasks[1]}").json()["done"]
    tmp = api.create(root + "/views", {"title": "临时", "view_kind": "kanban"})
    endpoint = root + "/views/" + str(tmp)
    assert len(api(endpoint + "/buckets").json()["items"]) == 3
    api(endpoint, code=204, method="DELETE")
    removed(db, tmp)
    assert all(api(f"/tasks/{tid}").json()["id"] == tid for tid in tasks)
    print("PASS lane capacity, zero vs omission, fallback placement and view cleanup without card loss")


def exercise(api, db):
    root, view, _, other, listing_id = project(api)
    board = root + "/views/" + str(view["id"])
    listing = root + "/views/" + str(listing_id)
    tasks = [int(task(api, root, title=f"Task {i}").split("/")[-1]) for i in range(5)]
    routes = layouts(api, db, root, tasks)
    schemas(api, db, root, board, listing, tasks)
    columns(api, db, root, board, tasks)
    versions = reorder(api, listing, tasks, other)
    saved = private_views(api, db, board, tasks)
    access(api, db)
    return routes, tasks, versions, saved


def private_views(api, db, board, tasks):
    fid = api.create("/filters", fields(f"id = {tasks[0]}"))
    path = "/projects/" + str(-1 - fid)
    views = path + "/views"
    listing = api.create(views, {"title": "个人列表", "view_kind": "list"})
    private = api.create(views, {"title": "个人看板", "view_kind": "kanban"})
    endpoint = views + "/" + str(private)
    buckets = endpoint + "/buckets"
    original = lane_tasks(api, board + "/buckets")
    assert set(ids(api(views).json())) >= {listing, private}
    assert ids(api(views + f"/{listing}/tasks").json()) == [tasks[0]]
    assert sorted(t for lane in lane_tasks(api, buckets).values() for t in lane) == [tasks[0]]
    before = snapshot(db, path)
    for who in (EDITOR, READER, OTHER):
        for route, verb, data in [
            (views, "POST", {"title": "Injected", "view_kind": "kanban"}),
            (endpoint, "PUT", {"title": "Injected", "view_kind": "list"}),
            (endpoint, "DELETE", None),
            (buckets, "POST", {"title": "Injected"}),
            (f"/tasks/{tasks[0]}/position", "PUT", {"project_view_id": listing, "position": 101})]:
            api(route, who, 403, data=data, method=verb)
    api(f"/tasks/{tasks[1]}/position", code=403, method="PUT",
        data={"project_view_id": listing, "position": 101})
    assert snapshot(db, path) == before
    for v in (listing, private):
        pos = api(f"/tasks/{tasks[0]}/position", method="PUT",
                  data={"project_view_id": v, "position": 101}).json()
        assert pos["task_id"] == tasks[0] and pos["project_view_id"] == v and pos["position"] == 101
    patch(api, endpoint, {"title": "只看我的"})
    target = api.create(buckets, {"title": "私人列"})
    move = buckets + f"/{target}/tasks"
    if api.legacy:
        # .81 cannot acquire the second project lock for a private board.
        # Check the refusal and the old placement before retrying on Rust.
        reply = api(move, code=409, method="PUT", data={"task_id": tasks[0]})
        assert reply.json()["code"] == 20250 and not lane_tasks(api, buckets)[target]
    else:
        api(move, method="PUT", data={"task_id": tasks[0]})
        assert lane_tasks(api, buckets)[target] == [tasks[0]]
    assert lane_tasks(api, board + "/buckets") == original
    api(views + "/" + str(listing), code=204, method="DELETE")
    removed(db, listing)
    print("PASS private list and Kanban lifecycle, denied non-members and non-owners, unchanged source board")
    return endpoint, target, tasks[0]


def access(api, db):
    root, view, middle, _, listing_id = project(api)
    tasks = [int(task(api, root).split("/")[-1]) for _ in range(3)]
    views = root + "/views"
    listing = views + "/" + str(listing_id)
    board = views + "/" + str(view["id"])
    buckets = board + "/buckets"
    end = buckets + "/" + str(middle)
    order = listing + "/task-order"
    pos = f"/tasks/{tasks[0]}/position"
    grants = {"projects": ["views_task_order", "views_buckets", "views_buckets_tasks"],
              "projects_views": ["read_all", "read_one"], "projects_views_tasks": ["read_all"]}
    expanded = {**grants, "projects": grants["projects"] + [
        "views_task_order_create", "views_buckets_create", "views_buckets_delete",
        "views_buckets_update", "views_buckets_tasks_update"],
        "projects_views": grants["projects_views"] + ["create", "delete", "update"], "tasks": ["position"]}
    revoke = {}
    for level, scopes in enumerate((grants, expanded)):
        link = api(root + "/shares", code=201, data={"permission": level, "name": "合成访问"}).json()
        token = api("/shares/" + link["hash"] + "/auth", None, data={}).json()["token"]
        api.headers["link" + str(level)] = "Bearer " + token
        revoke["link" + str(level)] = root + "/shares/" + str(link["id"])
        key = api("/tokens", code=201, data={
            "title": "Synthetic board", "permissions": scopes,
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()
        api.headers["key" + str(level)] = "Bearer " + key["token"]
        revoke["key" + str(level)] = "/tokens/" + str(key["id"])
    before = snapshot(db, root)
    page = api(order).json()
    req = dict(task_ids=[ids(page)[-1]], before_task_id=ids(page)[0], order_version=page["order_version"])
    for actor in (None, OTHER, READER, "link0", "key0", EDITOR, "link1", "key1"):
        for route in (views, listing, listing + "/tasks", buckets, buckets + "/tasks", order):
            api(route, actor, 401 if actor is None else 403 if actor == OTHER else 200)
        if actor == "key1":
            continue
        denied = 401 if actor in (None, "key0") else 403
        api(views, actor, denied, data={"title": "no", "view_kind": "table"})
        patch(api, listing, {"title": "no"}, actor, denied)
        api(listing, actor, denied, method="PUT", data={"title": "no", "view_kind": "table"})
        api(listing, actor, denied, method="DELETE")
        if actor in (EDITOR, "link1"):
            continue
        for route, verb, data in [(buckets, "POST", {"title": "no"}), (end, "PUT", {"title": "no"}),
                                  (end, "DELETE", None), (end + "/tasks", "PUT", {"task_id": tasks[1]}),
                                  (pos, "PUT", {"project_view_id": listing_id, "position": 123}), (order, "POST", req)]:
            api(route, actor, denied, method=verb, data=data)
    assert before == snapshot(db, root)
    extra = views + "/" + str(api.create(views, {"title": "记录", "view_kind": "table"}, "key1"))
    patch(api, extra, {"title": "排序"}, "key1")
    assert api(extra, "key1", method="PUT", data={"title": "列表", "view_kind": "list"}).json()["title"] == "列表"
    api(extra, "key1", 204, method="DELETE")
    api(order, "key1", data=req)
    for index, actor in enumerate(("link1", "key1")):
        dest = api.create(buckets, {"title": "A"}, actor)
        at = buckets + "/" + str(dest)
        api(at, actor, method="PUT", data={"title": "B", "position": 71})
        api(at + "/tasks", actor, method="PUT", data={"task_id": tasks[1]})
        assert lane_tasks(api, buckets)[dest] == [tasks[1]]
        api(pos, actor, method="PUT", data={"project_view_id": listing_id, "position": 100 + index})
        api(at, actor, 204, method="DELETE")
    for route in revoke.values():
        api(route, code=204, method="DELETE")
    before = snapshot(db, root)
    for actor in revoke:
        code = 400 if actor.startswith("link") and not api.legacy else 401
        api(order, actor, code)
        api(buckets, actor, code, data={"title": "no"})
        api(pos, actor, code, method="PUT", data={"project_view_id": listing_id, "position": 222})
    assert before == snapshot(db, root)
    print("PASS anonymous, foreign, reader/editor, read/write project links, scoped keys and revocation")


def reread(api, records):
    (route, computed), tasks, (order, seq, version), (private, target, tid) = records
    assert ids(api(route + "/tasks").json()) == [tasks[2]]
    assert lane_tasks(api, computed + "/buckets") == {0: [tasks[2]], 1: [tasks[1]]}
    current = api(order, READER).json()
    assert ids(current) == seq and current["order_version"] == version
    assert api(private).json()["title"] == "只看我的"
    assert lane_tasks(api, private + "/buckets")[target] == [tid]
    print("PASS reopened filtered task lists, private and computed lanes, exact manual order and version")


@contextmanager
def reject_commit(db, table):
    # The helper rejects non-temporary databases. Triggers are disposable.
    assert table in {"project_views", "buckets", "task_positions", "task_buckets"}
    sql(db, f"""CREATE FUNCTION reject_board() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$;
             CREATE CONSTRAINT TRIGGER reject_board AFTER INSERT OR UPDATE OR DELETE ON {table}
             DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_board()""")
    try:
        yield
    finally:
        sql(db, f"DROP TRIGGER reject_board ON {table}; DROP FUNCTION reject_board()")


def rollback(api, db):
    root, view, middle, _, listing_id = project(api)
    tasks = [int(task(api, root).split("/")[-1]) for _ in range(3)]
    views = root + "/views"
    listing = views + "/" + str(listing_id)
    board = views + "/" + str(view["id"])
    buckets = board + "/buckets"
    end = buckets + "/" + str(middle)
    api(end + "/tasks", EDITOR, method="PUT", data={"task_id": tasks[1]})
    before = snapshot(db, root)
    page = api(listing + "/task-order").json()
    seq = ids(page)
    req = dict(task_ids=[seq[-1]], before_task_id=seq[0], order_version=page["order_version"])
    cases = {
        "project_views": [(views, "POST", {"title": "More", "view_kind": "kanban"}),
                          (board, "PATCH", {"title": "Discard"}),
                          (board, "PUT", {"title": "Other", "view_kind": "table"}),
                          (board, "DELETE", None)],
        "buckets": [(buckets, "POST", {"title": "More"}), (end, "PUT", {"title": "Other"}),
                    (end, "DELETE", None)],
        "task_positions": [(listing + "/task-order", "POST", req),
                           (f"/tasks/{seq[-1]}/position", "PUT", {"project_view_id": listing_id, "position": 0})],
        "task_buckets": [(buckets + f"/{view['done_bucket_id']}/tasks", "PUT", {"task_id": tasks[1]})],
    }
    for table, commands in cases.items():
        with reject_commit(db, table):
            for route, method, data in commands:
                if method == "PATCH":
                    patch(api, route, data, status=500)
                else:
                    api(route, method=method, data=data, code=500)
                assert snapshot(db, root) == before
    assert api(listing + "/task-order").json()["order_version"] == page["order_version"]
    assert lane_tasks(api, buckets)[middle] == [tasks[1]]
    assert not api(f"/tasks/{tasks[1]}").json()["done"]
    print("PASS ten deferred failures preserved task and view rows, completion, rank and lane associations")


def contend(api, peer, db):
    root, view, _, _, listing_id = project(api)
    views = root + "/views"
    listing = views + "/" + str(listing_id)
    order = listing + "/task-order"
    buckets = views + "/" + str(view["id"]) + "/buckets"
    for i in range(28):
        task(api, root, title=f"Rank {i}")
    first = api(order).json()
    second = peer(order + "?page=2").json()
    seq = ids(first) + ids(second)
    assert len(set(seq)) == 28 and len(ids(first)) == 25
    assert first["order_version"] == second["order_version"]
    assert first["next_task_id"] == seq[25] and second["previous_task_id"] == seq[24]
    capacity = api.create(buckets, {"title": "One", "limit": 1})
    dest = buckets + f"/{capacity}/tasks"

    def move(side, actor, index):
        return side(order, actor, None, data=dict(task_ids=[seq[index]], before_task_id=seq[0],
                                                 order_version=first["order_version"]))

    def drag(side, actor, i):
        return side(dest, actor, None, method="PUT", data={"task_id": seq[i]})

    with ThreadPoolExecutor(2) as pool:
        a, b = compete(pool, lambda: move(api, OWNER, -1), lambda: move(peer, EDITOR, -2))
        assert sorted([a.status_code, b.status_code]) == [200, 409]
        chosen = seq[-1] if a.status_code == 200 else seq[-2]
        current = ids(peer(order).json()) + ids(api(order + "?page=2").json())
        assert current == [chosen] + [t for t in seq if t != chosen]
        a, b = compete(pool, lambda: drag(api, OWNER, 1), lambda: drag(peer, EDITOR, 2))
        assert sorted([a.status_code, b.status_code]) == [200, 412]
        lanes = lane_tasks(api, buckets)
        assert lanes[capacity] == [seq[1] if a.status_code == 200 else seq[2]]
        assert sorted(t for lane in lanes.values() for t in lane) == sorted(seq)
        old = api(listing).json()["title"]

        def rename(side, name):
            return patch(side, listing, [change("title", old, "test"), change("title", name)], status=None)
        a, b = compete(pool, lambda: rename(api, "A"), lambda: rename(peer, "B"))
        assert sorted([a.status_code, b.status_code]) == [200, 409]
        assert peer(listing).json()["title"] == ("A" if a.status_code == 200 else "B")
    assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
    print("PASS two workers, paginated 28-task order, one-slot lane and conditional title races")


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        with old(db, files) as url:
            legacy = login(url, True)
            first = exercise(legacy, db)
            rollback(legacy, db)
        with new(db, files) as url, new(db, files) as peer_url:
            api = login(url)
            private, target, tid = first[-1]
            assert not lane_tasks(api, private + "/buckets")[target]
            api(private + f"/buckets/{target}/tasks", method="PUT", data={"task_id": tid})
            reread(api, first)
            second = exercise(api, db)
            rollback(api, db)
            contend(api, Side(peer_url, api.headers, False), db)
        with old(db, files) as url:
            legacy = login(url, True)
            reread(legacy, first)
            reread(legacy, second)
            print("PASS .81 downgrade preserved both sets of records")


if __name__ == "__main__":
    main()
