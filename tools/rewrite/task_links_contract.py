"""Assignment and relation commands, SDK-248..251 and 270..271, on one disposable clone."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time

from automation_contract import login
from record_contention import compete
from restore import database, dump, new, old, restore, verify_lab
from routine_contract import project
from tasks_contract import call, ids, reject_commit, versions
from teams_contract import OWNER, READER, EDITOR, OTHER, Side
from traffic_http import sql

INVERSE = {"related": "related", "blocking": "blocked", "precedes": "follows",
           "duplicates": "duplicateof", "subtask": "parenttask", "copiedfrom": "copiedto"}
INVERSE.update({v: k for k, v in list(INVERSE.items())})


def create(api, root, n=2):
    return [api.create(root + "/tasks", {"title": "关联 " + str(i)}) for i in range(n)]


def path(task):
    return f"/tasks/{task}"


def team(*users):
    return {"assignees": [{"id": user} for user in users]}


def edge(other, kind="related"):
    return {"other_task_id": other, "relation_kind": kind}


def connected(api, a, b, kind, expected, who=OWNER):
    for task, other, label in ((a, b, kind), (b, a, INVERSE[kind])):
        related = api(path(task), who).json().get("related_tasks") or {}
        assert [row["id"] for row in related.get(label) or []] == ([other] if expected else [])


def clocks(db, tid):
    assert isinstance(tid, int)
    return sql(db, f"""SELECT t.xmin::text, p.xmin::text
        FROM tasks t JOIN projects p ON t.project_id=p.id WHERE t.id={tid}""").split("|")


def observed(api, db, tid, route, verb, data, actor=OWNER):
    # The .81 listener commits independently. Wait for the previous clock
    # transaction so the next write does not race it in reverse lock order.
    previous = clocks(db, tid)
    reply = call(api, route, verb, data, actor, {"POST": 201, "PUT": 200, "DELETE": 204}[verb])
    deadline = time.monotonic() + 8
    while True:
        task, root = clocks(db, tid)
        if task == root and task not in previous:
            return reply
        assert api.legacy and time.monotonic() < deadline, ("clock", verb, route)
        time.sleep(.04)


def assignments(api, db):
    root, *_ = project(api)
    a, b = create(api, root)
    route = path(a) + "/assignees"
    bulk = route + "/bulk"
    uid, viewer, stranger = [api("/user", who).json()["id"] for who in (EDITOR, READER, OTHER)]
    before = versions(db, root)
    for data in ([uid], {"user_id": uid, "task_id": b}, {"user_id": uid, "extra": 1},
                 {"user_id": "x"}, {"user_id": uid, "created": "wrong"}):
        api(route, code=422, data=data)
    for data in ([[uid]], {"assignees": [[uid]]}, {"assignees": [{"id": uid, "extra": 1}]},
                 {"assignees": [{"id": uid, "name": 9}]}, {**team(uid), "unknown": False}):
        api(bulk, code=422, method="PUT", data=data)
    api(route, code=404, data={"user_id": 999999999})
    api(route, code=403, data={"user_id": stranger})
    assert versions(db, root) == before
    reply = observed(api, db, a, route, "POST", {"user_id": uid, "$schema": "TaskAssignee",
        "created": "2003-02-01T00:00:00Z"}, EDITOR)
    assert reply.json()["user_id"] == uid
    before = versions(db, root)
    assert api(route, code=400, data={"user_id": uid}).json()["code"] == 4021
    api(bulk, code=403, data=team(viewer, stranger), method="PUT")
    assert versions(db, root) == before
    assert ids(api(route).json()) == [uid]
    supplied = team(uid, viewer)
    supplied["assignees"][1].update(name="Do not save", username="Wrong", email="fake@example.test")
    observed(api, db, a, bulk, "PUT", supplied, EDITOR)
    rows = api(route, READER).json()
    assert sorted(ids(rows)) == sorted([uid, viewer])
    assert not any(user.get("email") or user.get("name") == "Do not save" for user in rows["items"])
    assert ids(api(route + "?q=edit", READER).json()) == [uid]
    pages = [api(route + f"?page={n}&per_page=1").json() for n in (1, 2)]
    assert all(p["total"] == 2 for p in pages) and sorted(ids(pages[0]) + ids(pages[1])) == sorted([uid, viewer])
    observed(api, db, a, route + "/" + str(uid), "DELETE", None, EDITOR)
    api(route + "/" + str(uid), EDITOR, 204, method="DELETE")
    assert ids(api(route).json()) == [viewer]
    for missing in ({}, {"assignees": None}):
        if api.legacy:
            # .81's empty-list fast path deletes assignments directly
            # without a clock event, even when the list is absent or null.
            previous = clocks(db, a)
            api(bulk, method="PUT", data=missing)
            assert clocks(db, a) == previous
            assert not ids(api(route).json())
            observed(api, db, a, route, "POST", {"user_id": viewer})
        else:
            before = versions(db, root)
            api(bulk, code=422, data=missing, method="PUT")
            assert before == versions(db, root)
    if api.legacy:
        previous = clocks(db, a)
        api(bulk, method="PUT", data=team())
        assert clocks(db, a) == previous
    else:
        observed(api, db, a, bulk, "PUT", team())
    assert not ids(api(route).json())
    observed(api, db, a, route, "POST", {"user_id": uid})
    print("PASS assignment validation, membership, pagination, real profiles, clocks and explicit empty list")
    return root, a, b, uid


def relations(api, db):
    root, *_ = project(api)
    a, b, c = create(api, root, 3)
    route = path(a) + "/relations"
    before = versions(db, root)
    for extra in ({"id": 8}, {"extra": True}, {"task_id": "x"}, {"created_by": [7]},
                  {"created_by": {"unknown": 3}}, {"created": "bad"}, {"relation_kind": "invalid"}):
        api(route, code=422, data={**edge(b), **extra})
    api(route, code=422, data=[b, "related"])
    assert api(route, code=400, data=edge(a)).json()["code"] == 4010
    api(route, code=404, data=edge(999999999))
    api(route + "/related/" + str(b), code=404, method="DELETE")
    assert before == versions(db, root)
    uid = api("/user", EDITOR).json()["id"]
    for kind in INVERSE:
        result = observed(api, db, a, route, "POST", dict(edge(b, kind), task_id=c,
            created_by={"id": 100000}, created="2000-01-01T00:00:00Z"), EDITOR).json()
        assert result["task_id"] == a and result["other_task_id"] == b and result["relation_kind"] == kind
        assert result["created_by"]["id"] == uid
        connected(api, a, b, kind, True, READER)
        before = versions(db, root)
        assert api(route, code=409, data=edge(b, kind)).json()["code"] == 4008
        assert versions(db, root) == before
        # The reverse operation must also remove the original.
        inverse = path(b) + f"/relations/{INVERSE[kind]}/{a}"
        observed(api, db, b, inverse, "DELETE", None, EDITOR)
        connected(api, a, b, kind, False, READER)
    for parent, child in ((a, b), (b, c)):
        observed(api, db, parent, path(parent) + "/relations", "POST", edge(child, "subtask"))
    before = versions(db, root)
    rejected = api(path(c) + "/relations", code=409, data=edge(a, "subtask"))
    assert rejected.json()["code"] == 4023 and versions(db, root) == before
    print("PASS all eleven relation directions, trusted actor, inverse deletion, duplicate and cycle refusal")
    return root, a, b, c


def permissions(api, db):
    root, *_ = project(api)
    a, b = create(api, root)
    route = path(a) + "/assignees"
    uid = api("/user", EDITOR).json()["id"]
    viewer = api("/user", READER).json()["id"]
    rel = path(a) + "/relations"
    revoke = {}
    share_id = {}
    for level in range(2):
        link = api(root + "/shares", code=201, data={"permission": level, "name": "审阅"}).json()
        token = api("/shares/" + link["hash"] + "/auth", None, data={}).json()["token"]
        key = "link" + str(level)
        share_id[key] = link["id"]
        api.headers[key] = "Bearer " + token
        revoke[key] = root + "/shares/" + str(link["id"])
        perms = {"tasks_assignees": ["read_all"]}
        if level:
            perms["tasks_assignees"] += ["create", "delete", "update_bulk"]
            perms["tasks_relations"] = ["create", "delete"]
        issued = api("/tokens", code=201, data={"title": "Synthetic assignment", "permissions": perms,
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()
        api.headers["key" + str(level)] = "Bearer " + issued["token"]
        revoke["key" + str(level)] = "/tokens/" + str(issued["id"])

    operations = [(route, "POST", {"user_id": uid}), (route + "/bulk", "PUT", team(uid, viewer)),
                  (route + "/" + str(uid), "DELETE", None),
                  (rel, "POST", edge(b)), (rel + "/related/" + str(b), "DELETE", None)]
    before = versions(db, root)
    for actor in (None, OTHER, READER, "link0", "key0", "link1", "key1"):
        api(route, actor, 401 if actor is None else 403 if actor == OTHER else 200)
        if actor in ("link1", "key1"):
            continue
        for url, verb, data in operations:
            call(api, url, verb, data, actor, 401 if actor in (None, "key0") else 403)
    assert versions(db, root) == before
    for actor in ("link1", "key1"):
        for url, verb, data in operations:
            result = observed(api, db, a, url, verb, data, actor)
            if url == rel:
                expected = -share_id[actor] if actor == "link1" else api("/user").json()["id"]
                assert result.json()["created_by"]["id"] == expected
                connected(api, a, b, "related", True, READER)
        connected(api, a, b, "related", False)
        assert ids(api(route, actor).json()) == [viewer]
        observed(api, db, a, route + "/" + str(viewer), "DELETE", None, actor)
    other = "/projects/" + str(api.create("/projects", {"title": "另一个项目"}))
    foreign = create(api, other, 1)[0]
    for actor in (EDITOR, "link1"):
        api(rel, actor, 403, data=edge(foreign))
    for url in revoke.values():
        api(url, code=204, method="DELETE")
    before = versions(db, root)
    for actor in revoke:
        code = 400 if actor.startswith("link") and not api.legacy else 401
        api(route, actor, code)
        for url, verb, data in operations:
            call(api, url, verb, data, actor, code)
    assert versions(db, root) == before
    print("PASS anonymous, foreign, read and write links, negative attribution, scoped keys and revocation")


def across(api, db):
    root, *_ = project(api)
    a = create(api, root, 1)[0]
    remote = "/projects/" + str(api.create("/projects", {"title": "另一个人"}, OTHER))
    b = api.create(remote + "/tasks", {"title": "私有任务"}, OTHER)
    source = path(a) + "/relations"
    target = path(b) + "/relations"
    route = source + "/blocking/" + str(b)
    api(source, code=403, data=edge(b, "blocking"))
    sharing = remote + "/users"
    api(sharing, OTHER, 201, data={"username": OWNER, "permission": 0})
    prior = versions(db, remote)
    old = clocks(db, b)
    observed(api, db, a, source, "POST", edge(b, "blocking"))
    connected(api, a, b, "blocking", True)
    assert clocks(db, b) == old
    projected = api(path(a), READER).json().get("related_tasks") or {}
    assert not projected.get("blocking")
    api(target + "/blocked/" + str(a), code=403, method="DELETE")
    api(sharing + "/" + OWNER, OTHER, 204, method="DELETE")
    before = versions(db, root), versions(db, remote)
    api(route, code=403, method="DELETE")
    assert before == (versions(db, root), versions(db, remote))
    api(sharing, OTHER, 201, data={"username": OWNER, "permission": 0})
    observed(api, db, a, route, "DELETE", None)
    connected(api, a, b, "blocking", False)
    assert prior == versions(db, remote)
    print("PASS write on source, read on target, hidden reverse links, target revocation and unchanged target clocks")


def rollback(api, db):
    root, *_ = project(api)
    a, b = create(api, root)
    uid = api("/user", EDITOR).json()["id"]
    viewer = api("/user", READER).json()["id"]
    assignment = path(a) + "/assignees"
    relation = path(a) + "/relations"
    observed(api, db, a, assignment, "POST", {"user_id": uid})
    observed(api, db, a, relation, "POST", edge(b))
    before = versions(db, root), clocks(db, a)
    cases = {"task_assignees": [(assignment, "POST", {"user_id": viewer}),
                                (assignment + "/bulk", "PUT", team(viewer)),
                                (assignment + "/" + str(uid), "DELETE", None)],
             "task_relations": [(relation, "POST", edge(b, "blocking")),
                                (relation + f"/related/{b}", "DELETE", None)]}
    for table, commands in cases.items():
        with reject_commit(db, table):
            for route, verb, data in commands:
                call(api, route, verb, data, status=500)
                assert before == (versions(db, root), clocks(db, a))
    assert ids(api(assignment).json()) == [uid]
    connected(api, a, b, "related", True)
    connected(api, a, b, "blocking", False)
    print("PASS five deferred failures left assignments, inverse pairs and both clocks unchanged")


def contend(api, peer, db):
    root, *_ = project(api)
    a, b, c, d = create(api, root, 4)
    uid = api("/user", READER).json()["id"]
    assignees = path(a) + "/assignees"
    with ThreadPoolExecutor(2) as pool:
        first, second = compete(pool, lambda: api(assignees, OWNER, None, data={"user_id": uid}),
                                lambda: peer(assignees, EDITOR, None, data={"user_id": uid}))
        assert sorted([first.status_code, second.status_code]) == [201, 400]
        assert [r.json()["code"] for r in (first, second) if r.status_code == 400] == [4021]
        assert ids(api(assignees, READER).json()) == [uid]
        left, right = compete(pool, lambda: api(path(a) + "/relations", OWNER, None, data=edge(b, "blocking")),
                              lambda: peer(path(b) + "/relations", EDITOR, None, data=edge(a, "blocked")))
        assert sorted([left.status_code, right.status_code]) == [201, 409]
        assert [r.json()["code"] for r in (left, right) if r.status_code == 409] == [4008]
        connected(api, a, b, "blocking", True, READER)
        for parent, child in ((a, b), (c, d)):
            api(path(parent) + "/relations", code=201, data=edge(child, "subtask"))
        left, right = compete(pool, lambda: api(path(b) + "/relations", OWNER, None, data=edge(c, "subtask")),
                              lambda: peer(path(d) + "/relations", EDITOR, None, data=edge(a, "subtask")))
        assert sorted([left.status_code, right.status_code]) == [201, 409]
        assert [r.json()["code"] for r in (left, right) if r.status_code == 409] == [4023]
        connected(api, b, c, "subtask", left.status_code == 201)
        connected(api, d, a, "subtask", right.status_code == 201)
    assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
    print("PASS two-worker duplicate assignment, inverse creation and disjoint cycle races")


def reopen(api, db, state, remove=False):
    (_, task, _, uid), (_, a, b, c) = state
    assign = path(task) + "/assignees"
    assert ids(api(assign, READER).json()) == [uid]
    connected(api, a, b, "subtask", True, READER)
    connected(api, b, c, "subtask", True, READER)
    if remove:
        observed(api, db, task, assign + "/" + str(uid), "DELETE", None)
        assert not ids(api(assign, READER).json())
        observed(api, db, c, path(c) + f"/relations/parenttask/{b}", "DELETE", None)
        connected(api, b, c, "subtask", False)
        connected(api, a, b, "subtask", True)
    print("PASS reopened records", "and removed only selected rows" if remove else "with reverse projections")


def exercise(api, db):
    state = assignments(api, db), relations(api, db)
    permissions(api, db)
    across(api, db)
    rollback(api, db)
    return state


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
            first = exercise(login(url, True), db)
        with new(db, files) as url, new(db, files) as peer_url:
            api = login(url)
            reopen(api, db, first)
            second = exercise(api, db)
            contend(api, Side(peer_url, api.headers, False), db)
        with old(db, files) as url:
            api = login(url, True)
            reopen(api, db, first)
            reopen(api, db, second, remove=True)
            print("PASS .81 downgrade and inverse removal")


if __name__ == "__main__":
    main()
