"""Destructive cases operate only on projects created by this isolated run."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import time

src=Path(__file__).resolve().parents[2]
fixtures=runpy.run_path(str(src/"versions/interop.py"))
drive,identity,sql,client,save,issue=(fixtures[k] for k in ("drive","identity","sql","client","save","issue"))
exchange=runpy.run_path(str(src/"shares/interop.py"))["exchange"]


def project(owner,title="QA",parent=0):
    data={"title":title}
    if parent:
        data["parent_project_id"]=parent
    return int(owner("/projects",body=data,code=201).json()["id"])


def task(owner,p,title="QA"):
    return int(owner(f"/projects/{p}/tasks",body={"title":title},code=201).json()["id"])


def guest(base,owner,p,level):
    share=owner(f"/projects/{p}/shares",body={"name":"Test","permission":level},code=201).json()
    return client(base,exchange(base,share))


def remove(actor,p,code=204):
    return actor(f"/projects/{p}",method="DELETE",code=code)


def until_locked(p):
    for _ in range(24):
        if sql(f"SELECT count(*) FROM pg_stat_activity WHERE state='active' AND wait_event='PgSleep' "
            f"AND query LIKE 'BEGIN; SELECT id FROM projects WHERE id={p} %'")=="1":
            return
        time.sleep(.04)
    raise RuntimeError("The fixture failed to acquire an exclusive project lock")


def checks(go,base,accounts):
    (uid,_,token,_),(other,login,t2,_)=accounts
    owner,admin,old=client(base,token),client(base,t2),client(go,token)
    p=project(old,"Root")
    child=project(old,"Child",p)
    tid=task(old,child)
    sibling=project(owner,"Other")
    private=task(owner,sibling)
    for n in [0,-1,-2]:
        remove(owner,n,403)
    remove(client(base,None),p,401)
    remove(admin,p,403)
    for level in (0,1):
        remove(guest(base,owner,p,level),p,403)
    read=client(base,issue(old,{"projects":["read_one"]})["token"])
    remove(read,p,401)
    owner(f"/projects/{p}/users",body={"username":login["username"],"permission":1},code=201)
    remove(admin,p,403)
    owner(f"/projects/{p}/users/"+login["username"],method="PUT",body={"permission":2})
    g=guest(base,owner,p,2)
    remove(g,child,403)
    assert sql(f"SELECT project_id FROM tasks WHERE id={tid}")==str(child)
    print("ok • pseudo projects, link boundary, write without admin, anonymous and limited API key denials")

    sql(f"UPDATE users SET default_project_id={child} WHERE id IN({uid},{other})")
    for actor in [admin,g,client(go,t2)]:
        assert remove(actor,p,412).json()["code"]==3012
    assert old(f"/tasks/{tid}").json()["project_id"]==child
    remove(owner,p)
    assert sql(f"SELECT count(*) FROM users WHERE id IN({uid},{other}) AND default_project_id=0")=="2"
    assert sql(f"SELECT count(*) FROM tasks WHERE id={tid}")=="0"
    assert old(f"/tasks/{private}").json()["project_id"]==sibling
    remove(owner,p,403)
    remove(g,p,400)
    print("ok • .81 and Rust protect a descendant owner's default, owner may remove it, sibling survives")

    p=project(old,"Old")
    c=project(old,"Nested",p)
    leaf=project(owner,"Leaf",c)
    active=task(owner,p)
    removed=task(old,leaf)
    owner(f"/tasks/{removed}",method="DELETE",code=204)
    old(f"/projects/{leaf}/versions",body=save("Hidden task not captured"))
    sql(f"UPDATE projects SET is_archived=true WHERE id IN({p},{c},{leaf})")
    assert old(f"/projects/{p}").json()["is_archived"]
    key=client(base,issue(old,{"projects":["delete"]})["token"])
    key(f"/projects/{p}",code=401)
    remove(key,p)
    assert sql(f"SELECT count(*) FROM tasks WHERE id IN({active},{removed})")=="0"
    assert sql(f"SELECT count(*) FROM projects WHERE id IN({p},{c},{leaf})")=="0"
    assert sql(f"SELECT count(*) FROM project_versions WHERE project_id={leaf}")=="0"
    new=project(owner,"New")
    c=project(owner,"Nested",new)
    owner(f"/projects/{c}/versions",body=save("New snapshot"))
    remove(old,new)
    assert sql(f"SELECT count(*) FROM project_versions WHERE project_id={c}")=="0"
    print("ok • .81 → Rust scoped deletion of archived tree, reverse deletion of Rust history, live and tombstoned tasks")


def concurrency(base,accounts):
    (uid,_,token,_),(other,login,t2,_)=accounts
    owner,member=client(base,token),client(base,t2)
    p=project(owner,"Rights")
    child=project(owner,"Child",p)
    target=project(owner,"Outside")
    owner(f"/projects/{p}/users",body={"username":login["username"],"permission":2},code=201)

    def while_locked(sql_after,call):
        with ThreadPoolExecutor(max_workers=1) as pool:
            hold=pool.submit(sql,f"BEGIN; SELECT id FROM projects WHERE id={p} FOR UPDATE; "
                f"SELECT pg_sleep(1.5); {sql_after}; COMMIT;")
            until_locked(p)
            call()
            hold.result()

    while_locked(f"DELETE FROM users_projects WHERE user_id={other} AND project_id={p}",
                 lambda:remove(member,p,403))
    link=owner(f"/projects/{p}/shares",body={"permission":2},code=201).json()
    visitor=client(base,exchange(base,link))
    while_locked(f"UPDATE link_shares SET permission=0 WHERE id={link['id']}",
                 lambda:remove(visitor,p,403))
    while_locked(f"DELETE FROM project_ancestors WHERE ancestor_id={p} AND project_id={child}; "
                 f"UPDATE projects SET parent_project_id=0 WHERE id={child}",lambda:remove(owner,p,409))
    owner(f"/projects/{p}")
    owner(f"/projects/{child}")
    print("ok • member and link revoked during wait, stale subtree changed while waiting, all three fail closed")
    sql(f"INSERT INTO project_ancestors(project_id,ancestor_id,depth) VALUES({target},{p},1)")
    try:
        remove(owner,p,409)
    finally:
        sql(f"DELETE FROM project_ancestors WHERE project_id={target} AND ancestor_id={p}")
    remove(owner,p)
    assert owner(f"/projects/{child}").json()["id"]==child
    assert owner(f"/projects/{target}").json()["id"]==target
    print("ok • inconsistent hierarchy blocks deletion without consuming another project's rows")


def media(go,base,root,accounts):
    (uid,_,token,_),(other,login,t2,_)=accounts
    owner,member=client(base,token),client(base,t2)
    p=project(owner,"Team")
    c=project(owner,"Hidden",p)
    tid=task(owner,c,"Camera")
    team=owner("/teams",body={"name":"Team"},code=201).json()["id"]
    owner(f"/teams/{team}/members",body={"username":login["username"]},code=201)
    owner(f"/projects/{p}/teams",body={"permission":1,"team_id":team},code=201)
    image=drive["png"]()
    file=member("/drive/files",files={"file":("poster.png",image)}).json()["file_id"]
    path=f"/drive/files/{file}"
    aid=member(path+"/attach",body={"revision":1,"task_id":tid}).json()["id"]
    v=owner(f"/projects/{c}/versions",body=save("Secret")).json()["id"]
    resource=f"/projects/{c}/versions/{v}/files/{file}"
    live=f"/tasks/{tid}/attachments/{aid}"
    h1=drive["assert_revalidate"](member,resource,"image/png",image)
    h2=drive["assert_revalidate"](member,live,"image/png",image)
    visitor=guest(base,owner,c,2)
    assert visitor(live).content==image
    visitor(resource,code=403,**h1)
    visitor(path+"/download",code=401)
    owner(f"/teams/{team}/members/"+login["username"],method="DELETE",code=204)
    member(resource,code=403,**h1)
    member(live,code=403,**h2)
    client(go,t2)(resource,code=403)
    assert member(path+"/download").content==image
    locations=member(path+"/usages").json()
    assert {u["kind"] for u in locations}=={"attachment","project_history"}
    assert all(r["restricted"] and not r["title"] and not r["url"] for r in locations)
    owner(f"/projects/{c}/users",body={"username":login["username"],"permission":0},code=201)
    member(resource,code=304,**h1)
    member(live,code=304,**h2)
    owner(f"/projects/{c}/users/"+login["username"],method="DELETE",code=204)
    member(resource,code=403,**h1)
    print("ok • old members lose both current and saved media access before ETag, Drive references redact, admin link can only fetch live attachment")

    # A guest upload has no personal Drive. Remove its visible attachment and
    # retain it only via a checkpoint. Other versions keep their own originals.
    g=guest(base,owner,p,2)
    public=task(owner,p,"Lane")
    entry=g(f"/tasks/{public}/attachments",files={"files":("guest.png",image)},code=201).json()["success"][0]
    asset=entry["file"]["id"]
    hidden=owner(f"/projects/{p}/versions",body=save("Guest")).json()["id"]
    owner(f"/tasks/{public}/attachments/{entry['id']}",method="DELETE",code=204)
    assert owner(f"/projects/{p}/versions/{hidden}/files/{asset}").content==image
    owner(f"/projects/{p}/versions/schedule",method="PUT",body={"enabled":True})
    backup=project(owner,"Outside")
    spare=task(owner,backup)
    entry2=g(f"/tasks/{public}/attachments",files={"files":("retained.png",image)},code=201).json()["success"][0]
    retained=entry2["file"]["id"]
    sql(f"""INSERT INTO task_attachments(task_id,file_id,created_by_id,created) VALUES({spare},{retained},{uid},now());
        INSERT INTO task_comments(task_id,author_id,comment,created,updated) VALUES({tid},{other},'Keep until commit',now(),now());
        INSERT INTO task_index_aliases(project_id,index,task_id) VALUES({p},101,{spare}),({backup},102,{public}),({backup},103,{spare});
        INSERT INTO webhooks(project_id,target_url,events,created_by_id,created,updated)
            VALUES({p},'https://example.invalid','[]',{uid},now(),now())""")
    keep=owner(f"/projects/{backup}/versions",body=save("Other project")).json()["id"]
    outside=f"/projects/{backup}/versions/{keep}/files/{retained}"
    owner(f"/tasks/{spare}/attachments/"+sql(f"SELECT id FROM task_attachments WHERE task_id={spare}"),method="DELETE",code=204)
    assert owner(outside).content==image
    probe=f"erase_probe_{p}"
    sql(f"""CREATE FUNCTION {probe}() RETURNS trigger LANGUAGE plpgsql AS
        $$BEGIN RETURN NULL; END$$;
        CREATE TRIGGER {probe} BEFORE DELETE ON projects FOR EACH ROW WHEN(OLD.id={c}) EXECUTE FUNCTION {probe}()""")
    try:
        remove(g,p,409)
    finally:
        sql(f"DROP TRIGGER {probe} ON projects; DROP FUNCTION {probe}()")
    assert all((root/str(f)).read_bytes()==image for f in (file,asset,retained))
    assert owner(resource).content==image and owner(live).content==image
    assert owner(f"/projects/{p}/versions/schedule").json()["enabled"]
    assert owner(f"/projects/{c}/versions").json()["total"]==1
    assert sql(f"SELECT count(*) FROM task_comments WHERE task_id={tid}")=="1"
    print("ok • partial child delete injected, rollback restores tasks, files, users, histories and daily schedule")

    remove(g,p)
    assert not (root/str(asset)).exists()
    assert not sql(f"SELECT id FROM files WHERE id={asset}")
    assert member(path+"/download").content==image
    assert not member(path+"/usages").json()
    assert owner(outside).content==image
    assert sql(f"SELECT count(*) FROM task_index_aliases WHERE project_id={backup}")=="1"
    assert sql(f"SELECT task_id FROM task_index_aliases WHERE project_id={backup}")==str(spare)
    for table in ["webhooks","project_versions","project_version_schedules","project_version_task_refs",
                  "project_version_file_refs","project_version_counters","project_version_objects",
                  "project_views","link_shares","users_projects","team_projects","project_task_counters"]:
        assert sql(f"SELECT count(*) FROM {table} WHERE project_id IN({p},{c})")=="0",table
    assert sql(f"SELECT count(*) FROM project_version_entities WHERE version_id IN({v},{hidden})")=="0"
    assert sql(f"SELECT count(*) FROM task_comments WHERE task_id={tid}")=="0"
    assert sql(f"SELECT count(*) FROM subscriptions WHERE (entity_type=2 AND entity_id IN({p},{c})) "
               f"OR (entity_type=3 AND entity_id IN({tid},{public}))")=="0"
    assert sql(f"SELECT count(*) FROM project_ancestors WHERE project_id IN({p},{c}) OR ancestor_id IN({p},{c})")=="0"
    assert owner(f"/tasks/{spare}").json()["project_id"]==backup
    remove(owner,backup)
    assert not (root/str(retained)).exists()
    assert (root/str(file)).read_bytes()==image
    print("ok • link cascade, aliases, hooks, schedules and subscriptions cleaned; personal and outside historical originals protected")


if __name__=="__main__":
    with identity["servers"](compass_schema=True) as (go,server):
        assert sql("SELECT current_database()")=="identity"
        accounts=[drive["acl"]["register"](server) for _ in range(2)]
        with drive["local_server"](0) as (base,root):
            checks(go,base,accounts)
            concurrency(base,accounts)
            media(go,base,root,accounts)
