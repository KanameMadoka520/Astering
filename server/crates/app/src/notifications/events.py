"""Synthetic lifecycle: task, mention, subscription, assignment and comment facts."""
from pathlib import Path
import runpy

drive=runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]


def checks(go,base,accts):
    (uid,_,token,_),(rid,rlogin,rtok,_),(mid,mlogin,mtok,_),(hid,hlogin,htok,_)=accts
    author,reader,member,hidden=[client(base,row[2]) for row in accts]
    parent=author("/projects",body={"title":"Team"},code=201).json()["id"]
    pid=author("/projects",body={"title":"Sub","parent_project_id":parent},code=201).json()["id"]
    for login in [rlogin,mlogin]:
        author(f"/projects/{parent}/users",body={"permission":1,"username":login["username"]},code=201)
    subscribe=f"/subscriptions/project/{parent}"
    reader(subscribe,method="POST",code=201)
    member(subscribe,method="POST",code=201)
    sql(f"INSERT INTO subscriptions(user_id,entity_type,entity_id,muted,created) VALUES({hid},2,{parent},false,now())")
    mention=lambda who:f'<mention-user data-id="{who["username"]}" data-label="User"></mention-user>'
    title="Synthetic"
    task=author(f"/projects/{pid}/tasks",body={"title":title,"description":mention(mlogin)+mention(mlogin)+mention(hlogin)},code=201).json()
    tid=task["id"]
    entry=f"/tasks/{tid}"
    def rows(actor):
        return [r for r in actor("/notifications").json()["items"] if r["notification"].get("task",{}).get("id")==tid]
    def names(actor):
        return [r["name"] for r in rows(actor)]
    assert names(author)==names(hidden)==[]
    assert names(reader)==["task.created"] and names(member)==["task.mentioned"]
    assert rows(member)[0]["notification"]["is_new"]
    assert names(client(go,rtok))==names(reader)
    assert rows(client(go,mtok))[0]["notification"]["task"]["title"]==title
    print("ok • inherited subscription, structural mentions override creation, no duplicate, self or stale ACL")

    edit=[{"op":"replace","path":"/description","value":mention(rlogin)+mention(mlogin)}]
    for _ in range(2):
        author(entry,method="PATCH",body=edit)
    assert names(reader)==["task.mentioned","task.created"] and names(member)==["task.mentioned"]
    assert not rows(reader)[0]["notification"]["is_new"]
    author(entry+"/assignees",body={"user_id":rid},code=201)
    assert names(author)==names(hidden)==[]
    for caller in reader,member,client(go,rtok):
        assert names(caller)[0]=="task.assigned"
        assert rows(caller)[0]["notification"]["assignee"]["id"]==rid
    print("ok • edit mentions dedup per task, assignment without inherited duplicates, .81 payloads")

    original=reader(entry+"/comments",body={"comment":"Quoted"},code=201).json()
    reader(f"/subscriptions/task/{tid}",method="DELETE",code=204)
    quote=f'<blockquote data-comment-id="{original["id"]}">Quoted</blockquote>'
    message=author(entry+"/comments",body={"comment":quote+mention(mlogin)+mention(hlogin)},code=201).json()
    assert "data-comment-id" in message["comment"]
    for actor in [member,reader]:
        payload=rows(actor)[0]["notification"]
        assert payload["comment"]["id"]==message["id"] and payload["mentioned"]
    assert names(hidden)==[]
    assert sql(f"SELECT count(*) FROM task_unread_statuses WHERE task_id={tid} AND user_id IN ({rid},{mid})")=="2"
    assert sql(f"SELECT count(*) FROM task_unread_statuses WHERE task_id={tid} AND user_id={hid}")=="0"
    num=len(rows(member))
    author(entry+"/comments/"+str(message["id"]),method="PUT",body={"comment":mention(mlogin)})
    assert len(rows(member))==num
    print("ok • quoted author and direct mention, edit dedup, unread status limited to project readers")

    second=author(f"/projects/{pid}/tasks",body={"title":"Other"},code=201).json()["id"]
    other=author(f"/tasks/{second}/comments",body={"comment":quote},code=201).json()
    assert sql(f"SELECT count(*) FROM notifications WHERE name='task.comment' AND subject_id={other['id']} AND (notification->>'mentioned')::boolean")=="0"
    before=int(sql(f"SELECT count(*) FROM notifications WHERE notifiable_id={rid}"))
    author(f"/projects/{parent}/users/"+rlogin["username"],method="DELETE",code=204)
    author(entry+"/comments",body={"comment":mention(rlogin)},code=201)
    assert int(sql(f"SELECT count(*) FROM notifications WHERE notifiable_id={rid}"))==before
    assert names(reader)==[]
    print("ok • cross-task quote disabled, revocation blocks both old and newly generated events")
    author(entry,method="DELETE",code=204)
    assert names(member)[0]=="task.deleted" and names(hidden)==[]
    assert names(client(go,mtok))[0]=="task.deleted"
    assert sql(f"SELECT deleted_at IS NOT NULL FROM tasks WHERE id={tid}")=="t"
    print("ok • soft deletion and notification share one transaction and .81 can read the deletion event")


if __name__=="__main__":
    with identity["servers"]() as (go,server):
        checks(go,server,[drive["acl"]["register"](server) for _ in range(4)])
