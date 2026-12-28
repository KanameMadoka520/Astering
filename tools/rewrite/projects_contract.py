"""Synthetic SDK-152–159, 161, 165–166, 168–169 across .81 → Rust → .81."""
from datetime import datetime
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from automation_contract import login
from duplicate_http import png
from restore import database, dump, new, old, restore, verify_lab
from routine_contract import change, patch
from teams_contract import OWNER, READER, EDITOR, OTHER
from traffic_http import sql


def compare(written, read, where):
    # The two processes have different authorities in their schema URLs.
    if isinstance(written, dict):
        assert written.keys() == read.keys(), (where, written.keys() ^ read.keys())
        for key, value in written.items():
            if key != "$schema":
                compare(value, read[key], where + "." + key)
    elif isinstance(written, list):
        assert len(written) == len(read), (where, len(written), len(read))
        for index, value in enumerate(written):
            compare(value, read[index], f"{where}[{index}]")
    elif isinstance(written, str) and written.endswith("Z") and "T" in written and written != read:
        assert datetime.fromisoformat(written) == datetime.fromisoformat(read), where
    else:
        assert written == read and isinstance(written, bool) == isinstance(read, bool), (where, written, read)


def stable(db, pid):
    return sql(db, f"""SELECT
        (SELECT row(xmin::text,updated,background_file_id) FROM projects WHERE id={pid}),
        (SELECT array_agg(row(xmin::text,user_id) ORDER BY user_id)
            FROM favorites WHERE entity_id={pid} AND kind=2),
        (SELECT array_agg(row(xmin::text,id) ORDER BY id)
            FROM project_lifecycle_events WHERE project_id={pid})""")


def create(api, token):
    code = token + "code"
    saved = api("/projects", code=201, data=dict(title=token + " 航线", identifier=code,
                hex_color="#00aabb", description="<p>Stored</p>", is_favorite=True,
                is_completed=True, owner={"username": OTHER})).json()
    pid = saved["id"]
    assert type(pid) is int and pid > 0 and saved["max_permission"] is None
    assert saved["identifier"] == code.upper() and saved["hex_color"] == "00aabb"
    assert saved["owner"]["username"] == OWNER and saved["position"] > 0
    assert not saved["is_completed"]
    assert {v["view_kind"] for v in saved["views"]} == {"list", "gantt", "table", "kanban"}
    path = f"/projects/{pid}"
    board = next(v for v in saved["views"] if v["view_kind"] == "kanban")
    assert len(api(f"{path}/views/{board['id']}/buckets").json()["items"]) == 3
    for actor, level in [(READER, 0), (EDITOR, 1)]:
        api.create(path + "/users", dict(username=actor, permission=level))
    for actor, level in [(OWNER, 2), (EDITOR, 1), (READER, 0)]:
        row = api(path, actor).json()
        assert row["max_permission"] == level and row["is_favorite"] is (actor == OWNER)
        page = api(f"/projects?q={token.lower()}&expand=permissions", actor).json()
        assert page["total"] == 1
        assert next(p for p in page["items"] if p["id"] == pid)["max_permission"] == level
    assert not api(f"/projects?q={token}", OTHER).json()["total"]
    api(path, None, 401)
    api(path, OTHER, 403)
    favorites = api("/projects/-1").json()
    assert favorites["id"] == -1 and favorites["is_favorite"]
    for query in ("?is_archived=bad", "?page=0", "?expand=bad", "?expand=permissions,permissions"):
        api("/projects" + query, code=422)
    for query in ("%25", "_"):
        assert pid in {row["id"] for row in api("/projects?q=" + query).json()["items"]}
    for body, status, error in [
        ({}, 422, 2002), (dict(title="bad", hex_color="xyz"), 422, 2002),
        (dict(title="bad", parent_project_id=-1), 412, 3009),
        (dict(title="same", identifier=code.upper()), 400, 3007),
    ]:
        assert api("/projects", code=status, data=body).json()["code"] == error
    api("/projects", code=422, data=dict(title="bad", extra=True))
    child = api.create("/projects", dict(title=token + " 子项目", parent_project_id=pid))
    pages = [api(f"/projects?q={token}&per_page=1&page={n}").json() for n in (1, 2)]
    assert all(p["total"] == 2 and p["total_pages"] == 2 for p in pages)
    assert {v["id"] for p in pages for v in p["items"] if v["id"] > 0} == {pid, child}
    return pid, child


def edit(api, db, pid, child, token):
    path = f"/projects/{pid}"
    doc = api(path).json()
    before = stable(db, pid)
    for op in ([], {}, {"position": int(doc["position"])}, [change("title", doc["title"])],
               [change("id", pid, "test"), change("updated", doc["updated"], "test")]):
        assert not patch(api, path, op, status=304).content
    patch(api, path, [change("title", "discard"), change("title", "stale", "test")],
          status=422 if api.legacy else 409)
    for key, value in (("id", child), ("updated", "0001-01-01T00:00:00Z")):
        patch(api, path, [change(key, value, "test"), change("title", "discard")],
              status=422 if api.legacy else 409)
    if not api.legacy:
        patch(api, path, [{"op": "copy", "from": "/position", "path": "/parent_project_id"}], status=422)
        patch(api, path, [{"op": "move", "from": "/is_archived", "path": "/is_favorite"}], status=422)
    patch(api, path, [{"op": "remove", "path": "/title"}], status=422)
    patch(api, path, {"extra": True}, status=422)
    for parent, error in ((pid, 3010), (child, 3011)):
        assert patch(api, path, {"parent_project_id": parent}, status=412).json()["code"] == error
    for actor in (READER, OTHER):
        patch(api, path, {"title": "wrong"}, actor, 403)
        patch(api, path, {"is_favorite": True}, actor, 403)
        api(path, actor, 403, method="PUT", data={"title": "wrong"})
    for actor in (EDITOR, READER, OTHER):
        api(path, actor, 403, method="DELETE")
        api(path + "/completion", actor, 403, data={"completed": True})
    for body in ({"completed": 1}, {"completed": True, "extra": 1}):
        api(path + "/completion", code=422, data=body)
    assert before == stable(db, pid)
    partial = api(f"/projects/{child}", method="PUT",
                  data={"title": token + " 子分支", "position": 123456}).json()
    assert partial["parent_project_id"] == pid
    api(path, method="PUT", data={**doc, "title": token + " 替换", "is_completed": True,
                                  "owner": {"username": OTHER}})
    current = api(path).json()
    assert current["title"] == token + " 替换" and current["is_favorite"]
    assert current["owner"]["username"] == OWNER and not current["is_completed"]
    title = token + " 编辑"
    patch(api, path, [change("updated", current["updated"], "test"), change("title", title),
                      {"op": "remove", "path": "/identifier"}], EDITOR)
    patch(api, path, {"hex_color": None})
    patch(api, path, [{"op": "copy", "from": "/title", "path": "/description"}])
    current = api(path).json()
    assert current["title"] == current["description"] == title
    assert not current["hex_color"] and not current["identifier"] and current["is_favorite"]
    for state in (True, False):
        patch(api, path, {"is_archived": state})
        assert api(f"/projects/{child}").json()["is_archived"] is state
        assert api(f"/projects?q={token}&is_archived=1").json()["total"] == 2
        assert api(f"/projects?q={token}&is_archived=0").json()["total"] == (0 if state else 2)
        if state:
            assert patch(api, path, {"title": "wrong"}, status=412).json()["code"] == 3008
            denied = patch(api, f"/projects/{child}", {"is_archived": False}, status=412)
            assert denied.json()["code"] == 3016
    print("PASS project fields, paging, permissions, rejected writes, no-ops, PUT, PATCH and archive")


def complete(api, db, pid, child):
    path = f"/projects/{pid}"
    tid = api.create(path + "/tasks", {"title": "待办"})
    for request, state in [({"completed": True}, True), ({"completed": True}, True),
                           ({}, False), ({"completed": False}, False)]:
        saved = api(path + "/completion", code=201, data=request).json()
        assert saved["is_completed"] is state and saved["max_permission"] is None
        assert api(path, READER).json()["is_completed"] is state
    trace = sql(db, f"""SELECT string_agg(kind,',' ORDER BY id)
        FROM project_lifecycle_events WHERE project_id={pid}""")
    assert trace == "archived,unarchived,completed,reopened", trace
    assert not api(f"/tasks/{tid}").json()["done"]
    assert not api(f"/projects/{child}").json()["is_completed"]
    print("PASS completion and reopening, exactly one event per transition")


def calendar(api, db, pid):
    sql(db, f"""INSERT INTO project_lifecycle_events(project_id,kind,occurred_at)
        VALUES ({pid},'archived','2019-12-31 16:01'),({pid},'archived',NULL);
        INSERT INTO project_lifecycle_events(project_id,kind,occurred_at)
        SELECT {pid},'reopened','2020-02-29 12:00' FROM generate_series(1,25)""")
    for n, columns in enumerate([
        "start_date='2019-12-31 16:15',end_date='2020-01-03 15:00',due_date='2020-01-01',"
        "done=true,done_at='2020-01-01 16:00'",
        "all_day=true,all_day_start='2020-02-28',all_day_end='2020-03-01'",
        "start_date='2020-01-03 01:00',end_date='2020-01-01',due_date='2020-03-20'",
        "start_date='2020-03-08 05:30',end_date='2020-03-09 04:10'",
        "start_date='2020-04-04'",
        "start_date='2020-02-29 00:01',end_date='2020-02-29 04:00'",
    ]):
        tid = api.create(f"/projects/{pid}/tasks", {"title": f"航程 {n}"})
        sql(db, f"UPDATE tasks SET {columns} WHERE id={tid} AND project_id={pid}")
    for path in ("/projects/history", "/projects/timeline"):
        for bad in ("", "?year=1969", "?year=2020&page=bad", "?year=2020&project=-1"):
            api(path + bad, code=422)
        for bad in ("day=2020-2-1", "day=2020-02-31", "day=2021-01-01", "timezone=BadZone"):
            assert api(path + "?year=2020&" + bad, code=422).json()["code"] == 2002
        api(path + "?year=2020&project=&timezone=&page=")
    history = f"/projects/history?project={pid}&year=2020"
    timeline = f"/projects/timeline?project={pid}&year=2020"
    api(history + "&kind=bad", code=422)
    api(timeline + "&status=bad", code=422)
    assert api(history + "&day=2020-02-01&unknown=true", code=422).json()["code"] == 2002
    assert api(history, OTHER).json()["scope"]["projects"] == 0
    assert api(timeline, OTHER).json()["excluded_tasks"] == 0
    cases = {}
    for path, params in [
        (history, ("", "&timezone=Asia/Shanghai", "&unknown=true", "&kind=all&day=2020-02-29&page=2")),
        (timeline, ("", "&timezone=Asia/Shanghai", "&timezone=America/New_York", "&day=2020-02-29")),
    ]:
        for query in params:
            cases[path + query] = api(path + query, READER).json()
    assert cases[history + "&timezone=Asia/Shanghai"]["days"] == {"2020-01-01": 1}
    assert cases[history + "&unknown=true"]["items"][0]["occurred_at"].startswith("0001")
    for form in ("1", "TRUE", "t"):
        compare(cases[history + "&unknown=true"], api(history + "&unknown=" + form, READER).json(), form)
    api(history + "&unknown=bad", code=422)
    leap = cases[history + "&kind=all&day=2020-02-29&page=2"]
    assert leap["total"] == 25 and len(leap["items"]) == 1 and leap["total_pages"] == 2
    sh = cases[timeline + "&timezone=Asia/Shanghai"]
    assert (sh["dated_tasks"], sh["invalid_tasks"], sh["excluded_tasks"]) == (5, 1, 2)
    assert sh["scheduled_days"] == 7 and "2020-03-01" not in sh["days"]
    ny = cases[timeline + "&timezone=America/New_York"]
    assert ny["items"][0]["scheduled_spans"][-1] == dict(start="2020-03-08", end="2020-03-09")
    print("PASS unknown date, year boundary, leap day, DST, overlaps, timeline errors and private counts")
    return cases


def background(api, pid):
    path = f"/projects/{pid}"
    image = path + "/background"
    upload = path + "/backgrounds/upload"
    files = {"background": ("sheet.png", png, "image/png")}
    headers = {"X-Vikunja-Image-Mode": "original"}
    assert api(image, code=404).json()["code"] == 3015
    api(image, None, 401)
    for actor in (READER, OTHER):
        api(upload, actor, 403, method="PUT", files=files, headers=headers)
        api(image, actor, 403, method="DELETE")
    api(upload, code=400, method="PUT", files={"background": ("bad.txt", b"bad", "text/plain")})
    for n in range(2):
        loaded = api(upload, EDITOR, method="PUT", files=files, headers=headers).json()
        assert loaded["background_information"] == {"Type": "upload"}
        tag = verify_image(api, path)
        if not n:
            api(image, EDITOR, method="DELETE")
            assert api(image, code=404, headers=tag).json()["code"] == 3015
    print("PASS original background bytes, private caching, role checks and removal")


def verify_image(api, path):
    reply = api(path + "/background", READER)
    assert reply.headers["Cache-Control"] == "private, no-cache"
    assert reply.headers["Content-Type"] == "image/png" and reply.content == png
    tag = {"If-None-Match": reply.headers["ETag"]}
    api(path + "/background", READER, 304, headers=tag)
    api(path + "/background", OTHER, 403, headers=tag)
    assert api(path, READER).json()["background_information"] == {"Type": "upload"}
    return tag


def duplicate(api):
    source = api.create("/projects", {"title": "副本校验"})
    path = f"/projects/{source}"
    api.create(path + "/users", dict(username=READER, permission=0))
    a, b = [api.create(path + "/tasks", {"title": title}) for title in ("船", "帆")]
    api(f"/tasks/{a}/relations", code=201, data=dict(other_task_id=b, relation_kind="subtask"))
    copy = path + "/duplicate"
    api(copy, OTHER, 403, data={})
    api(copy, READER, 403, data={"parent_project_id": source})
    if not api.legacy:
        api(copy, code=409, data={}, headers={"X-Astering-Project-Updated": "stale"})
    replicas = []
    for shared in (False, True):
        reply = api(copy, code=201, data={"duplicate_shares": shared}).json()
        project = reply["duplicated_project"]
        assert project["id"] != source and project["title"].endswith(" - duplicate")
        replica = (f"/projects/{project['id']}", shared, a, b)
        verify_copy(api, replica)
        replicas.append(replica)
    assert replicas[0][0] != replicas[1][0]
    print("PASS private and shared copies preserve task graph and isolate grants")
    return replicas


def verify_copy(api, replica):
    path, shared, a, b = replica
    api(path, OTHER, 403)
    api(path, READER, 200 if shared else 403)
    tasks = api(path + "/tasks").json()
    copied = {row["title"]: row["id"] for row in tasks["items"]}
    assert tasks["total"] == 2 and not {a, b}.intersection(copied.values())
    graph = api(f"/tasks/{copied['船']}").json()["related_tasks"]
    assert graph["subtask"][0]["id"] == copied["帆"]


def delete_branch(api, db):
    pid = api.create("/projects", {"title": "清理"})
    child = api.create("/projects", {"title": "清理子项目", "parent_project_id": pid})
    api(f"/projects/{pid}", code=204, method="DELETE")
    assert sql(db, f"SELECT count(*) FROM projects WHERE id IN ({pid},{child})") == "0"
    for project in (pid, child):
        api(f"/projects/{project}", code=404 if api.legacy else 403)
    print("PASS deletion of a separate synthetic branch")


def exercise(api, db, token):
    print("Writing", ".81" if api.legacy else "Rust")
    pid, child = create(api, token)
    edit(api, db, pid, child, token)
    complete(api, db, pid, child)
    cases = calendar(api, db, pid)
    background(api, pid)
    replicas = duplicate(api)
    delete_branch(api, db)
    path = f"/projects/{pid}"
    cases[path] = api(path, READER).json()
    return path, cases, replicas


def reread(api, sample):
    path, cases, replicas = sample
    for target, written in cases.items():
        compare(written, api(target, READER).json(), target)
    verify_image(api, path)
    for replica in replicas:
        verify_copy(api, replica)
    print("PASS", ".81" if api.legacy else "Rust", "read project, calendar responses, media and copies", path)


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
            first = exercise(login(url, True), db, "AltGo")
        with new(db, files) as url:
            api = login(url)
            reread(api, first)
            second = exercise(api, db, "AltRs")
        with old(db, files) as url:
            legacy = login(url, True)
            reread(legacy, first)
            reread(legacy, second)
            print("PASS .81 downgrade preserved both sets of records")


if __name__ == "__main__":
    main()
