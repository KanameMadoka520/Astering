"""Subscription inheritance, revocation and event audience on a disposable .81 copy."""
from concurrent.futures import ThreadPoolExecutor
import os
import time
from record_contention import compete
from restore import verify_lab
from teams_contract import pair, Side, OWNER, EDITOR, READER, OTHER
from traffic_http import candidate, sql


def sub(side, actor, target, added, status=None, version=2, body=None):
    verb = ("PUT" if version == 1 else "POST") if added else "DELETE"
    return side("/subscriptions/" + target, actor, status, method=verb, version=version, data=body)


def remove(side, actor, target, version=2):
    reply = sub(side, actor, target, False, 200 if version == 1 else 204, version)
    if version == 1:
        assert set(reply.json()) == {"message"}
    else:
        assert not reply.content


def follow(side, actor, target, version=2):
    result = sub(side, actor, target, True, 201, version).json()
    assert result["entity"] + "/" + str(result["entity_id"]) == target
    assert result["id"] > 0 and result["created"]
    assert not set(result).difference({"$schema", "id", "created", "entity", "entity_id"})
    return result["id"]


def invalid(db, side, users):
    pid = side.create("/projects", {"title": "Boundary"})
    second = side.create("/projects", {"title": "Separate"})
    node = f"project/{pid}"
    for version in (1, 2):
        bad = (400, 2004) if version == 1 else (422, None)
        wrong = (412, 12001) if version == 1 else (422, None)
        for add in (True, False):
            sub(side, None, node, add, 401, version)
            sub(side, READER, node, add, 403, version)
            cases = [("wrong/1", wrong), ("task/not-number", bad),
                     ("project/9223372036854775808", bad), ("project/0", (404, 3001)),
                     ("task/-1", (404, 4002)), ("task/123456789", (404, 4002))]
            for target, (status, error) in cases:
                response = sub(side, READER, target, add, status, version)
                if error is not None:
                    assert response.json().get("code") == error
        data = {"user_id": users[READER], "entity_id": second}
        reply = sub(side, OWNER, node, True, 201, version, data).json()
        # The v1 Echo binder can switch the target from URL to JSON.
        # Both projects belong to this caller. Rust always uses the URL.
        expected = second if version == 1 and side.legacy else pid
        assert reply["entity_id"] == expected
        assert sql(db, f"""SELECT user_id,entity_id FROM subscriptions WHERE entity_type=2
                          AND entity_id IN ({pid},{second})""") == f"{users[OWNER]}|{expected}"
        remove(side, OWNER, f"project/{expected}", version)
        if version == 1:
            sub(side, OWNER, node, True, 400, version, ["bad"])
        else:
            assert sub(side, OWNER, node, True, 201, version, ["ignored"]).json()["entity_id"] == pid
            remove(side, OWNER, node, version)
    assert sql(db, f"SELECT count(*) FROM subscriptions WHERE entity_type=2 AND entity_id IN ({pid},{second})") == "0"
    print("PASS 227 228 v1/v2 invalid target, ID, anonymous and unauthorized access, path and caller binding")


def virtual(db, side, peer, users):
    pid = side.create("/projects", {"title": "Shared task"})
    task = side.create(f"/projects/{pid}/tasks", {"title": "On two lists"})
    grant(side, pid, EDITOR)
    follow(side, EDITOR, f"project/{pid}")
    side(f"/projects/{pid}/users", code=201, data={"username": READER, "permission": 1})
    side(f"/tasks/{task}", READER, method="PATCH", data=[
        dict(op="replace", path="/is_favorite", value=True)],
        headers={"Content-Type": "application/json-patch+json"})
    fid = side.create("/filters", dict(title="Synthetic", filters={"filter": f"id = {task}"}), READER)
    target = -1 - fid
    for project in (-1, target):
        node = f"project/{project}"
        for version in (1, 2):
            follow(side, READER, node, version)
            assert sub(peer, READER, node, True, 412, version).json()["code"] == 12002
            for host in (side, peer):
                assert not host(f"/projects/{project}", READER).json().get("subscription")
                listed = host(f"/projects/{project}/tasks", READER).json()["items"]
                rows = [row for row in listed if row["id"] == task]
                assert len(rows) == 1 and not rows[0].get("subscription")
                assert not host(f"/tasks/{task}", READER).json().get("subscription")
            if version == 2:
                # The editor follows the containing project, the reader only
                # a virtual list. Wait for the actual comment notification.
                comment(db, side, (side, peer), users, task, [EDITOR])
            if project == -1:
                follow(peer, OTHER, node, version)
                remove(side, OTHER, node, version)
            else:
                for add in (True, False):
                    sub(peer, OTHER, node, add, 403, version)
            remove(peer, READER, node, version)
    node = f"project/{target}"
    follow(side, READER, node)
    side(f"/filters/{fid}", READER, 204, method="DELETE")
    query = f"SELECT count(*) FROM subscriptions WHERE user_id={users[READER]} AND entity_type=2 AND entity_id={target}"
    assert sql(db, query) == "1"
    assert sub(peer, READER, node, True, 404).json()["code"] == 11001
    remove(peer, READER, node)
    assert sql(db, query) == "0"
    assert sub(side, READER, node, False, 404).json()["code"] == 11001
    print("PASS 227 228 favorites and filters, no task propagation, owner check and orphan removal")


def grant(side, pid, name):
    side(f"/projects/{pid}/users", code=201, data={"username": name, "permission": 0})


def comment(db, writer, readers, users, task, expected):
    cid = writer.create(f"/tasks/{task}/comments", {"comment": "Quiet update"})
    expected_ids = sorted(users[name] for name in expected)
    query = f"""SELECT notifiable_id FROM notifications WHERE name='task.comment'
                AND (notification->'comment'->>'id')::bigint={cid} ORDER BY notifiable_id"""
    for _ in range(25):
        result = [int(value) for value in sql(db, query).splitlines()]
        if result == expected_ids:
            break
        time.sleep(.1)
    assert result == expected_ids, (writer.legacy, result, expected_ids)
    for reader in readers:
        for actor in (READER, EDITOR):
            items = reader("/notifications?per_page=50", actor).json()["items"]
            found = [item for item in items if item["name"] == "task.comment"
                     and item["notification"].get("comment", {}).get("id") == cid]
            assert len(found) == int(actor in expected)
    return cid


def events(db, side, peer, users):
    root = side.create("/projects", {"title": "Family"})
    branch = side.create("/projects", {"title": "Branch", "parent_project_id": root})
    leaf = side.create("/projects", {"title": "Leaf", "parent_project_id": branch})
    tid = side.create(f"/projects/{leaf}/tasks", {"title": "Follow this"})
    for actor in (READER, EDITOR):
        grant(side, root, actor)
    parent, child, task = f"project/{root}", f"project/{branch}", f"task/{tid}"

    def expect(target):
        for origin in (side, peer):
            data = origin(f"/tasks/{tid}", READER).json().get("subscription")
            if target:
                assert data["id"] == target
            else:
                assert data is None

    top = follow(side, READER, parent, 1)
    follow(peer, EDITOR, parent)
    expect(top)
    remove(peer, READER, child, 1)
    expect(None)
    assert sub(side, READER, child, False, 403).status_code == 403
    comment(db, side, (side, peer), users, tid, [EDITOR])
    direct = follow(side, READER, child)
    expect(direct)
    comment(db, peer, (side, peer), users, tid, [READER, EDITOR])
    remove(peer, READER, task)
    side(f"/tasks/{tid}/assignees", data={"user_id": users[READER]}, code=201)
    expect(None)
    comment(db, peer, (side, peer), users, tid, [EDITOR])
    again = follow(peer, READER, task, 1)
    expect(again)
    remove(side, READER, parent)
    expect(again)
    remove(peer, EDITOR, parent)
    comment(db, peer, (side, peer), users, tid, [READER])
    # Revocation must also hide earlier comments, even if a stale direct
    # row from before ACL maintenance is still present.
    rust = peer if side.legacy else side
    rust(f"/projects/{root}/users/{READER}", method="DELETE", code=204)
    sql(db, f"""INSERT INTO subscriptions(user_id,entity_type,entity_id,muted,created)
               VALUES({users[READER]},3,{tid},false,now()) ON CONFLICT DO NOTHING""")
    sub(rust, READER, task, True, 403)
    comment(db, rust, (side, peer), users, tid, [])
    assert not any(item["notification"].get("task", {}).get("id") == tid
                   for item in rust("/notifications?per_page=50", READER).json()["items"])
    remove(rust, READER, task)
    assert sql(db, f"SELECT count(*) FROM subscriptions WHERE entity_type=3 AND entity_id={tid} AND user_id={users[READER]}") == "0"
    print("PASS 227 228 three levels, task mute, assignment, real comment audience, revocation and stale cleanup")


def move(side, child, parent):
    response = side(f"/projects/{child}", method="PATCH", data=[
        dict(op="replace", path="/parent_project_id", value=parent)],
        headers={"Content-Type": "application/json-patch+json"})
    assert response.json()["parent_project_id"] == parent


def races(db, files, legacy, left, users):
    first, second = [left.create("/projects", {"title": title}) for title in ("Subscribed", "Quiet")]
    for project in (first, second):
        grant(left, project, READER)
    parent = f"project/{first}"
    uid = users[READER]
    with candidate(db, files) as extra, ThreadPoolExecutor(2) as pool:
        right = Side(extra+"/api", left.headers, False)
        for _ in range(4):
            replies = compete(pool, lambda: sub(left, READER, parent, True), lambda: sub(right, READER, parent, True))
            assert sorted(r.status_code for r in replies) == [201, 412]
            replies = compete(pool, lambda: sub(left, READER, parent, False), lambda: sub(right, READER, parent, False))
            assert sorted(r.status_code for r in replies) == [204, 403]
        root_id = follow(legacy, READER, parent)
        for _ in range(4):
            child = left.create("/projects", {"title": "Changes", "parent_project_id": first})
            task = left.create(f"/projects/{child}/tasks", {"title": "Moves"})
            entry = f"task/{task}"
            reply, _ = compete(pool, lambda: sub(left, READER, entry, False), lambda: move(right, child, second))
            assert reply.status_code in (204, 403)
            query = f"SELECT muted FROM subscriptions WHERE user_id={uid} AND entity_type=3 AND entity_id={task}"
            assert sql(db, query) == ("t" if reply.status_code == 204 else "")
            assert not legacy(f"/tasks/{task}", READER).json().get("subscription")
            move(right, child, first)
            for service in (legacy, left, right):
                data = service(f"/tasks/{task}", READER).json().get("subscription")
                if reply.status_code == 204:
                    assert data is None
                else:
                    assert data["id"] == root_id
        for _ in range(4):
            project = left.create("/projects", {"title": "Grant"})
            grant(left, project, READER)
            reply, _ = compete(pool, lambda: sub(left, READER, f"project/{project}", True),
                               lambda: right(f"/projects/{project}/users/{READER}", method="DELETE", code=204))
            assert reply.status_code in (201, 403)
            assert sql(db, f"SELECT count(*) FROM subscriptions WHERE user_id={uid} AND entity_type=2 AND entity_id={project}") == "0"
            legacy(f"/projects/{project}", READER, 403)
    assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
    print("PASS 227 228 two processes, 16 duplicate, reparent and revocation races with rollback reads")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with pair(False) as (db, files, old, new):
        users = {name: old("/user", name).json()["id"] for name in (OWNER, READER, EDITOR, OTHER)}
        for side, peer in ((old, new), (new, old)):
            print("Checking", ".81 -> Rust" if side.legacy else "Rust -> .81")
            invalid(db, side, users)
            virtual(db, side, peer, users)
            events(db, side, peer, users)
        races(db, files, old, new, users)
