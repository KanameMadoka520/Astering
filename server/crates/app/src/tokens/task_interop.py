"""Cross-version task API keys, exclusively on the isolated identity database."""
from pathlib import Path
import runpy

keys = runpy.run_path(str(Path(__file__).with_name("interop.py")))
identity, drive, client, issue, sql = (keys[k] for k in ("identity", "drive", "client", "issue", "sql"))

GRANTS = {
    "tasks": ["duplicate", "read", "routine", "routine_update", "routine_check_in",
              "routine_progress", "routine_history"],
    "tasks_relations": ["create", "delete"],
    "tasks_labels": ["read_all", "create", "delete", "update_bulk"],
    "labels": ["read_all", "read_one", "create", "update", "delete"],
    "reactions": ["create", "delete"],
}


def check(go, rust, accounts):
    (uid, _, first, _), (other, _, second, _) = accounts
    old, owner, outsider = client(go, first), client(rust, first), client(rust, second)
    for service in (old, owner):
        supported = service("/routes").json()
        for group, actions in GRANTS.items():
            missing = set(actions) - set(supported.get(group, {}))
            assert not missing, (group, missing, sorted(supported.get(group, {})))
    printed = issue(old, GRANTS)
    caller = client(rust, printed["token"])
    back = client(go, issue(owner, GRANTS)["token"])
    stranger = client(rust, issue(outsider, GRANTS)["token"])
    limited = client(rust, issue(owner, {"tasks": ["read_one"]})["token"])
    # Human control-plane sessions remain inaccessible.
    for path in ["/tokens", "/user", "/drive/files", "/tasks", "/notes"]:
        caller(path, code=401)
    for label, actor in (("Main", owner), ("Other", outsider)):
        pid = actor("/projects", body={"title": label}, code=201).json()["id"]
        path = f"/projects/{pid}/tasks"
        tid = actor(path, body={"title": label}, code=201).json()["id"]
        if actor is owner:
            task, sibling = f"/tasks/{tid}", actor(path, body={"title": "B"}, code=201).json()["id"]
            original = tid
        else:
            other_task = tid
    print("ok • both catalogues include all selected scopes and both services issue restricted keys")

    label_id = caller("/labels", body={"title": "Green", "hex_color": "ccdd11"}, code=201).json()["id"]
    label = f"/labels/{label_id}"
    assert back(label).json()["title"] == "Green"
    assert caller(label).json()["title"] == "Green"
    stranger(label, code=403)
    limited(label, code=401)
    patch = [{"op":"replace", "path":"/title", "value":"Blue"}]
    caller(label, body=patch, method="PATCH")
    assert caller(label, body={"title":"Yellow"}, method="PUT").json()["title"] == "Yellow"
    assert caller("/labels?q=Yellow").json()["items"][0]["id"] == label_id
    target = task+"/labels"
    limited(target, body={"label_id": label_id}, code=401)
    stranger(target, body={"label_id": label_id}, code=403)
    caller(target, body={"label_id": label_id}, code=201)
    assert caller(target).json()["items"][0]["id"] == label_id
    caller(target+f"/{label_id}", method="DELETE", code=204)
    caller(target+"/bulk", body={"labels":[{"id":label_id}]}, method="PUT")
    assert back(target).json()["items"][0]["id"] == label_id
    print("ok • creator-only label changes and per-task label ownership")

    edge = {"other_task_id": sibling, "relation_kind":"blocking"}
    limited(task+"/relations", body=edge, code=401)
    caller(task+"/relations", body={**edge, "other_task_id":other_task}, code=403)
    caller(task+"/relations", body=edge, code=201)
    caller(task+f"/relations/blocking/{sibling}", method="DELETE", code=204)
    comment = owner(task+"/comments", body={"comment":"note"}, code=201).json()["id"]
    for path in [task, f"/comments/{comment}"]:
        url = path+"/reactions"
        body = {"value":"🌟"}
        caller(url, code=401)
        limited(url, body=body, code=401)
        stranger(url, body=body, code=403)
        caller(url, body=body, code=201)
        assert owner(url).json()
        caller(url+"/delete", body=body)
        assert not owner(url).json()
    print("ok • task relationships, task and comment reactions, independent read scope")

    routine = task+"/routine"
    limited(routine, code=401)
    stranger(routine, code=403)
    current = caller(routine).json()
    config = {"revision":current["revision"],"enabled":True,"paused":False,"timezone":"Asia/Shanghai",
              "period":"daily","week_start":1,"month_day":1,"reset_hour":4,"reset_minute":15,"target":12,"unit":"次"}
    updated=caller(routine, body=config, method="PUT").json()["routine"]
    actor=client(rust,issue(owner,{"tasks":["routine"]})["token"])
    actor(routine, body=config, method="PUT", code=401)
    actor(routine+"/history", code=401)
    update=[{"op":"replace","path":"/unit","value":"节"}]
    out=caller(routine, body=update, method="PATCH").json()["routine"]
    assert out["revision"]>updated["revision"]
    fact={"revision":out["revision"],"date":out["date"]}
    caller(routine+"/progress",body={**fact,"amount":3})
    caller(routine+"/check-in",body={**fact,"completed":True})
    year,month,_=out["date"].split("-")
    assert caller(f"{routine}/history?year={year}&month={int(month)}").json()["total_checkins"]==1
    limited(task+"/duplicate",method="POST",code=401)
    stranger(task+"/duplicate",method="POST",code=403)
    copied=caller(task+"/duplicate",method="POST",code=201).json()["duplicated_task"]
    assert copied["id"]!=original and copied["routine"]["current_amount"]==0
    assert copied["labels"][0]["id"]==label_id
    sql(f"INSERT INTO task_unread_statuses(user_id,task_id) VALUES ({int(uid)},{int(original)}),({int(other)},{int(original)}) ON CONFLICT DO NOTHING")
    caller(task+"/read",method="PUT")
    assert sql(f"SELECT user_id FROM task_unread_statuses WHERE task_id={int(original)}")==str(other)
    caller(label,method="DELETE",code=204)
    owner(f"/tokens/{int(printed['id'])}",method="DELETE",code=204)
    caller(routine,code=401)
    print("ok • period revision, duplicate isolation, scoped read receipt and immediate revocation")


if __name__=="__main__":
    with identity["servers"]() as (go,service):
        accounts=[drive["acl"]["register"](service) for _ in range(2)]
        with drive["local_server"](accounts[1][0]) as (rust,_):
            check(go,rust,accounts)
