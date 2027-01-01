"""Run only with the synthetic identity DB and the ephemeral .81 process."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import time
import runpy
import secrets

origin=Path(__file__).resolve().parents[1]
drive=runpy.run_path(str(origin/"drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]
issue=runpy.run_path(str(origin/"tokens/interop.py"))["issue"]


def key():
    return secrets.token_hex(16)


def save(name):
    return {"name":name,"request_id":key()}


def restore(plan):
    return {"expected_current_hash":plan["current_hash"],"plan_hash":plan["plan_hash"],"request_id":key()}


def patch(path,field,value):
    return path, [{"op":"replace","path":"/"+field,"value":value}]


def same(owner,old,path):
    a=identity["normalized"](owner(path))
    b=identity["normalized"](old(path))
    assert a==b,(path,a,b)
    return a


def checks(go,base,accounts):
    (uid,_,token,_),(other,login,t2,_) = accounts
    owner,old,reader=client(base,token),client(go,token),client(base,t2)
    p=owner("/projects",body={"title":"版本 · A & B"},code=201).json()["id"]
    parent=f"/projects/{p}"
    tid=owner(parent+"/tasks",body={"title":"A","description":"<b>Task</b>"},code=201).json()["id"]
    task=f"/tasks/{tid}"
    path=parent+"/versions"
    assert same(owner,old,path)["total"]==0
    assert same(owner,old,path+"/schedule")["enabled"] is False
    for name in ["","  ","A"*161]:
        owner(path,body=save(name),code=422)
    owner(path,body={"name":"short","request_id":"x"},code=422)
    first=old(path,body=save("旧版")).json()
    v=path+"/"+str(first["id"])
    same(owner,old,v)
    same(owner,old,v+"/preview")
    same(owner,old,v+"/entities")
    same(owner,old,v+f"/entities/task/{tid}")
    same(owner,old,v+"/entities?kind=position&page=2&per_page=1")
    assert owner(v+"/entities?kind=task").json()["total"]==1
    owner(v+"/entities?kind=unknown",code=422)
    owner(path+"?per_page=101",code=422)
    second=save("新版 < >")
    with ThreadPoolExecutor(max_workers=2) as pool:
        copies=list(pool.map(lambda _:owner(path,body=second).json(),range(2)))
    assert copies[0]==copies[1]
    row=copies[0]
    assert row["new_object_bytes"]==0 and row["content_hash"]==first["content_hash"],(first,row)
    owner(path,body={**second,"name":"different"},code=409)
    newer=path+"/"+str(row["id"])
    assert same(owner,old,path)["total"]==2
    assert same(owner,old,newer+"/preview")["changes"]["total"]==0
    print("ok • .81 and Rust canonical gzip, content and plan hashes; metadata, references, pagination, concurrent retry")

    reader(path,code=403)
    reader(v+"/entities",code=403)
    owner(parent+"/users",body={"username":login["username"],"permission":0},code=201)
    reader(path)
    assert not reader(v+"/preview").json()["can_restore"]
    reader(path,body=save("Private"),code=403)
    reader(v,method="DELETE",body={"confirm_name":"旧版"},code=403)
    reader(path+"/schedule",code=403)
    link=owner(parent+"/shares",body={"name":"Share","permission":1},code=201).json()
    guest=client(base,client(base,None)("/shares/"+link["hash"]+"/auth",body={}).json()["token"])
    guest(parent)
    guest(path,code=403)
    guest(v,code=403)
    scoped=client(base,issue(old,{"projects_versions":["read_one"]})["token"])
    scoped(v)
    for endpoint in [path,v+"/entities",v+"/preview",path+"/schedule",parent]:
        scoped(endpoint,code=401)
    for endpoint in [path,v,v+"/preview",v+f"/entities/task/{tid}"]:
        client(base,None)(endpoint,code=401)
    owner(parent+"/users/"+login["username"],method="DELETE",code=204)
    reader(v+"/preview",code=403)
    print("ok • current read grants, anonymous/link denials, scoped .81 key, revocation and forbidden schedule access")

    schedule=path+"/schedule"
    result=owner(schedule,method="PUT",body={"enabled":True}).json()
    assert result["enabled"] and result["time_zone"]=="GMT"
    assert old(schedule).json()["next_run_at"].startswith(result["next_run_at"][:19])
    assert owner(schedule,method="PUT",body={"enabled":True}).json()==result
    owner(schedule,method="PATCH",body=[{"op":"test","path":"/enabled","value":False}],code=409)
    owner(schedule,method="PATCH",body=[{"op":"replace","path":"/time_zone","value":"UTC"}],code=422)
    assert not owner(schedule,method="PATCH",body=[{"op":"replace","path":"/enabled","value":False}]).json()["enabled"]
    assert same(owner,old,schedule)["enabled"] is False
    old(schedule,method="PUT",body={"enabled":True})
    assert owner(schedule).json()["enabled"]
    owner(schedule,method="PUT",body={"enabled":False})
    owner(newer,method="DELETE",body={"confirm_name":"wrong"},code=422)
    owner(newer,method="DELETE",body={"confirm_name":row["name"]},code=204)
    owner(newer,code=404)
    assert same(owner,old,path)["total"]==1
    assert same(owner,old,v+"/preview")["can_restore"]
    print("ok • saved schedule, exact confirmation, scoped collection and surviving shared objects")



def rollover(go,base,accounts):
    (uid,_,token,_),(other,login,t2,_) = accounts
    owner,old,reader=client(base,token),client(go,token),client(base,t2)
    p=owner("/projects",body={"title":"Versions 3"},code=201).json()["id"]
    parent=f"/projects/{p}"
    path=parent+"/versions"
    def create(name):
        return owner(parent+"/tasks",body={"title":name},code=201).json()["id"]
    a,b=create("Saved"),create("Later hidden")
    task=f"/tasks/{a}"
    foreign=reader("/projects",body={"title":"External"},code=201).json()["id"]
    external=reader(f"/projects/{foreign}/tasks",body={"title":"Foreign"},code=201).json()["id"]
    label=int(sql(f"INSERT INTO labels(title,created_by_id,created,updated) VALUES('Label',{uid},now(),now()) RETURNING id"))
    sql(f"""INSERT INTO label_tasks(label_id,task_id,created) VALUES({label},{a},now());
        INSERT INTO task_assignees(task_id,user_id,created) VALUES({a},{uid},now());
        INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
            VALUES({a},{b},'subtask',{uid},now()),({b},{a},'parenttask',{uid},now()),({a},{external},'related',{uid},now());
        INSERT INTO task_routines(task_id,enabled,timezone,created,updated) VALUES({a},true,'UTC',now(),now());
        INSERT INTO project_announcements(project_id,title,content,revision,updated,updated_by_id)
            VALUES({p},'Annotation','<b>Notice</b>',1,now(),{uid});
        INSERT INTO task_reminders(task_id,reminder,created) VALUES({a},'2030-01-01 03:00:00',now());
        UPDATE tasks SET created='2025-01-02T03:04:05.001990',percent_done=0.31250001,priority=4,
            due_date='2026-07-08T09:10:11',description='<p>A &amp; B</p>' WHERE id={a};
        UPDATE tasks SET all_day=true,all_day_start='2026-07-08',all_day_end='2026-07-10' WHERE id={b};""")
    # Old persisted content must compare equal including escaped HTML,
    # non-integer positions, NULL filters, zero instants and compound keys.
    checkpoint=old(path,body=save("Checkpoint")).json()
    v=path+"/"+str(checkpoint["id"])
    plan=same(owner,old,v+"/preview")
    assert plan["can_restore"] and not plan["changes"]["total"],plan
    entities=same(owner,old,v+"/entities")
    assert len({x["kind"] for x in entities["items"]})==11
    for entity in entities["items"]:
        same(owner,old,v+f"/entities/{entity['kind']}/{entity['entity_id']}")
    assert owner(path,body=save("Duplicate")).json()["new_object_bytes"]==0
    print("ok • 11 entity kinds, compound keys, rich text escaping, floats, all-day dates, .81 → Rust")

    newer=create("Added")
    owner(parent+"/users",body={"username":login["username"],"permission":0},code=201)
    owner(task+"/comments",body={"comment":"A later comment"},code=201)
    reader(v+"/restore",body=restore(plan),code=403)
    sql(f"""UPDATE tasks SET title='New content' WHERE id={a};
        INSERT INTO task_routine_checkins(task_id,local_date,timezone,completed_at,completed_by_id)
            VALUES({a},current_date,'UTC',now(),{uid});
        INSERT INTO task_routine_progress(task_id,schedule_key,local_date,period,timezone,period_start_at,period_end_at,
            amount,target,unit,updated_by_id,created,updated) VALUES({a},'test',current_date,'daily','UTC',now(),now(),2,3,'times',{uid},now(),now());
        INSERT INTO time_entries(user_id,task_id,project_id,start_time,end_time,created,updated)
            VALUES({uid},{a},{p},now()-interval '3 minutes',now(),now(),now());
        UPDATE project_announcements SET title='temporary',revision=4 WHERE project_id={p};
        UPDATE task_routines SET paused=true,revision=3 WHERE task_id={a};
        DELETE FROM label_tasks WHERE task_id={a};
        DELETE FROM task_assignees WHERE task_id={a};
        DELETE FROM task_reminders WHERE task_id={a};
        DELETE FROM task_relations WHERE task_id={b} AND other_task_id={a};
        UPDATE projects SET title='New project content' WHERE id={p};""")
    owner(f"/tasks/{b}",method="DELETE",code=204)
    old_count=owner(path).json()["total"]
    fail=owner(v+"/restore",body=restore(plan),code=409).json()
    assert fail["detail"]=="project_version_stale_preview"
    later=same(owner,old,v+"/preview?page=2&per_page=3")
    complete=same(owner,old,v+"/preview")
    assert complete["plan_hash"]==later["plan_hash"]
    assert complete["summary"]["removed_tasks"]==1 and complete["summary"]["added_tasks"]==1
    assert complete["preserved"]=={"permissions":True,"comments":1,"comment_attachments":0,"checkins":1,"progress":1,"time_entries":1}
    assert reader(v+"/preview").json()["plan_hash"]!=complete["plan_hash"]
    assert owner(path).json()["total"]==old_count
    print("ok • all changes bound to actor independent of pagination, stale preview rejection and accurate fact counts")

    request=restore(complete)
    with ThreadPoolExecutor(max_workers=2) as pool:
        copies=list(pool.map(lambda _:owner(v+"/restore",body=request).json(),range(2)))
    assert copies[0]==copies[1]
    result=copies[0]
    assert result["removed_task_ids"]==[newer] and result["verified"] and set(result["changed_task_ids"])=={a,b}
    assert old(v+"/restore",body=request).json()["version"]["id"]==result["version"]["id"]
    owner(v+"/restore",body={**request,"plan_hash":"0"*64},code=409)
    after=same(owner,old,path)
    assert after["total"]==old_count+2
    assert [r["kind"] for r in after["items"][:2]]==["restored","before_restore"]
    assert reader(parent).json()["title"]=="Versions 3"
    assert reader(task).json()["title"]=="Saved"
    assert owner(f"/tasks/{b}").json()["all_day"]
    owner(f"/tasks/{newer}",code=404)
    assert sql(f"SELECT count(*) FROM task_relations WHERE task_id={a} AND other_task_id={external}")=="1"
    assert sql(f"SELECT count(*) FROM task_routines WHERE task_id={a} AND NOT paused AND revision=4")=="1"
    assert sql(f"SELECT count(*) FROM project_announcements WHERE project_id={p} AND title='Annotation' AND revision=5")=="1"
    restored=path+"/"+str(result["version"]["id"])
    assert same(owner,old,restored+"/preview")["preserved"]==complete["preserved"]
    print("ok • transactional before/after, two simultaneous restores and .81 receipt replay, preserved ACL, activity and external relation")

    # .81 can restore a Rust safety checkpoint. The Rust idempotency path
    # returns its original receipt and does not restore a second time.
    before=path+"/"+str(result["before_version_id"])
    undo=restore(same(owner,old,before+"/preview"))
    reverted=old(before+"/restore",body=undo).json()
    assert owner(before+"/restore",body=undo).json()["version"]["id"]==reverted["version"]["id"]
    assert owner(task).json()["title"]=="New content" and reader(parent).json()["title"]=="New project content"
    assert owner(f"/tasks/{newer}").json()["title"]=="Added"
    print("ok • Rust safety version → .81 restore → Rust replay")



def media(base,root,accounts):
    (uid,_,token,_),(other,login,t2,_) = accounts
    owner,reader=client(base,token),client(base,t2)
    p=owner("/projects",body={"title":"Document"},code=201).json()["id"]
    parent,versions=f"/projects/{p}",f"/projects/{p}/versions"
    tid=owner(parent+"/tasks",body={"title":"Poster"},code=201).json()["id"]
    task=f"/tasks/{tid}"
    owner(parent+"/users",body={"permission":0,"username":login["username"]},code=201)
    image=drive["png"]()

    def attach():
        item=owner("/drive/files",files={"file":("poster.png",image)}).json()
        file=item["file_id"]
        aid=owner(f"/drive/files/{file}/attach",body={"task_id":tid,"revision":1}).json()["id"]
        return file,aid

    file,aid=attach()
    base_path=f"/drive/files/{file}"
    href=f"/api/v2{task}/attachments/{aid}"
    sql(f"""UPDATE tasks SET cover_image_attachment_id={aid},
        description='<b>Poster</b><img src="{href}"><img src="https://other.invalid{href}">' WHERE id={tid};
        UPDATE projects SET background_file_id={file} WHERE id={p};""")
    record=owner(versions,body=save("Media")).json()
    assert record["file_count"]==1 and record["referenced_file_bytes"]==len(image)
    v=versions+"/"+str(record["id"])
    resource=v+f"/files/{file}"
    tags=drive["assert_revalidate"](reader,resource,"image/png",image)
    reader(resource+"0",code=404,**tags)
    reader(base_path+"/download",code=404)
    owner(parent+"/users/"+login["username"],method="DELETE",code=204)
    reader(resource,code=403,**tags)
    desc=owner(v+f"/entities/task/{tid}").json()["content"]["description"]
    assert f"/api/v2{resource}" in desc and f"https://other.invalid{href}" in desc
    owner(task+f"/attachments/{aid}",method="DELETE",code=204)
    sql(f"UPDATE projects SET background_file_id=0 WHERE id={p}")
    report=owner(base_path+"/usages").json()
    assert [r["kind"] for r in report]==["project_history"],report
    revision=int(sql(f"SELECT revision FROM drive_files WHERE file_id={file}"))
    trash=owner(base_path,method="PATCH",body={"revision":revision,"action":"trash","confirm":True},code=409).json()
    assert trash["detail"]=="drive_in_use"
    # A historical tombstone cannot bypass a still-live saved-version pin.
    sql(f"UPDATE drive_files SET trashed_at=now(), revision=revision+1 WHERE file_id={file}")
    purge={"revision":revision+1,"action":"purge","confirm":True,"confirm_name":"poster.png"}
    assert owner(base_path,method="PATCH",body=purge,code=409).json()["detail"]=="drive_in_use"
    assert owner(resource).content==image
    print("ok • file provenance, URL rewriting, projection-only private media, revalidation after revoke and purge protection")

    spare,comment_image=attach()
    post=f'<img data-src="/api/v1{task}/attachments/{comment_image}">'
    sql(f"INSERT INTO task_comments(author_id,comment,task_id,created,updated) VALUES({uid},'{post}',{tid},now(),now())")
    # A missing original blocks the whole restore even when retained only
    # through a checkpoint. Repairing the synthetic file must unblock it.
    physical=root/str(file)
    physical.rename(root/"held")
    missing=owner(v+"/preview").json()
    assert not missing["can_restore"] and any(c["code"]=="project_version_file_missing" for c in missing["conflicts"])
    owner(v+"/restore",body=restore(missing),code=409)
    (root/"held").rename(physical)
    owner(task,method="DELETE",code=204)
    plan=owner(v+"/preview").json()
    assert plan["preserved"]["comment_attachments"]==1 and plan["can_restore"]
    result=owner(v+"/restore",body=restore(plan)).json()
    mapped=result["id_map"]["attachments"][str(aid)]
    assert mapped!=aid and owner(task+f"/attachments/{mapped}").content==image
    assert owner(task+f"/attachments/{comment_image}").content==image
    assert sql(f"SELECT comment FROM task_comments WHERE task_id={tid}")==post
    assert sql(f"SELECT cover_image_attachment_id FROM tasks WHERE id={tid}")==str(mapped)
    assert sql(f"SELECT background_file_id FROM projects WHERE id={p}")==str(file)
    assert f"/api/v2{task}/attachments/{mapped}" in sql(f"SELECT description FROM tasks WHERE id={tid}")
    assert physical.read_bytes()==image
    print("ok • missing original denial, revived task, retained comment image, remapped cover and inline media")

    # Save and restore after the old Kanban view was completely removed.
    board=int(sql(f"SELECT id FROM project_views WHERE project_id={p} AND view_kind=3"))
    bucket=int(sql(f"SELECT bucket_id FROM task_buckets WHERE task_id={tid} AND project_view_id={board}"))
    v=versions+"/"+str(owner(versions,body=save("Board")).json()["id"])
    owner(parent+f"/views/{board}",method="DELETE",code=204)
    plan=owner(v+"/preview").json()
    assert plan["summary"]["added_views"]==1
    restored=owner(v+"/restore",body=restore(plan)).json()
    target_board=restored["id_map"]["views"][str(board)]
    target_bucket=restored["id_map"]["buckets"][str(bucket)]
    assert target_board!=board
    assert sql(f"SELECT bucket_id FROM task_buckets WHERE task_id={tid} AND project_view_id={target_board}")==str(target_bucket)
    print("ok • removed board and buckets map to new live identities preserving placement")



def guards(go,base,accounts):
    (uid,_,token,_),(other,login,t2,_) = accounts
    owner,old,reader=client(base,token),client(go,token),client(base,t2)
    p=owner("/projects",body={"title":"Lock"},code=201).json()["id"]
    parent,versions=f"/projects/{p}",f"/projects/{p}/versions"
    foreign=reader("/projects",body={"title":"Foreign"},code=201).json()["id"]
    tid=owner(parent+"/tasks",body={"title":"Stable"},code=201).json()["id"]
    task=f"/tasks/{tid}"
    owner(parent+"/users",body={"permission":2,"username":login["username"]},code=201)
    v=versions+"/"+str(owner(versions,body=save("Checkpoint")).json()["id"])
    sql(f"UPDATE tasks SET title='New title' WHERE id={tid}")
    # Revoke while a request is already in flight but still waiting at the gate.
    plan=reader(v+"/preview").json()
    assert plan["can_restore"]
    def hold():
        sql(f"BEGIN; SELECT id FROM projects WHERE id={p} FOR UPDATE; SELECT pg_sleep(1.5); "
            f"DELETE FROM users_projects WHERE project_id={p} AND user_id={other}; COMMIT;")
    with ThreadPoolExecutor(max_workers=1) as pool:
        future=pool.submit(hold)
        for _ in range(10):
            if sql(f"SELECT count(*) FROM pg_stat_activity WHERE state='active' AND wait_event='PgSleep' "
                   f"AND query LIKE 'BEGIN; SELECT id FROM projects WHERE id={p} %'")=="1":
                break
            time.sleep(.05)
        else:
            raise AssertionError("fixture did not acquire the project lock")
        reader(v+"/restore",body=restore(plan),code=403)
        future.result()
    assert owner(task).json()["title"]=="New title" and owner(versions).json()["total"]==1
    print("ok • recheck role after concurrent administrator revocation while waiting at the project gate")

    sql(f"""UPDATE tasks SET title='Foreign secret',project_id={foreign} WHERE id={tid};
        INSERT INTO task_comments(author_id,comment,task_id,created,updated)
            VALUES({other},'secret comment',{tid},now(),now())""")
    moved=owner(v+"/preview").json()
    assert not moved["can_restore"] and any(c["code"]=="project_version_task_moved" for c in moved["conflicts"])
    assert "secret" not in repr(moved) and moved["preserved"]["comments"]==0
    entity=owner(v+f"/entities/task/{tid}").json()
    assert entity["current_content"] is None and entity["content"]["title"]=="Stable"
    owner(v+"/restore",body=restore(moved),code=409)
    assert reader(task).json()["title"]=="Foreign secret"
    sql(f"UPDATE tasks SET title='Live',project_id={p} WHERE id={tid}")
    owner(v.replace(f"projects/{p}/",f"projects/{foreign}/"),code=403)
    sql(f"UPDATE projects SET is_archived=true WHERE id={p}")
    archived=owner(v+"/preview").json()
    assert not archived["can_restore"] and archived["conflicts"][0]["code"]=="project_version_archived"
    owner(v+"/restore",body=restore(archived),code=409)
    owner(versions+"/schedule",method="PUT",body={"enabled":True},code=412)
    sql(f"UPDATE projects SET is_archived=false WHERE id={p}")
    print("ok • moved task and private comments never leak; archived restore rejected")

    plan=owner(v+"/preview").json()
    assert plan["can_restore"]
    # A fixture-only trigger mutates this synthetic project's title after the
    # expected write. Verification must abort *all* changes and both saves.
    fn=f"version_probe_{p}"
    sql(f"""CREATE FUNCTION {fn}() RETURNS trigger LANGUAGE plpgsql AS
        $$BEGIN NEW.title:='Injected'; RETURN NEW; END$$;
        CREATE TRIGGER {fn} BEFORE UPDATE ON tasks FOR EACH ROW WHEN(NEW.id={tid}) EXECUTE FUNCTION {fn}();""")
    try:
        assert owner(v+"/restore",body=restore(plan),code=409).json()["detail"]=="project_version_verification"
    finally:
        sql(f"DROP TRIGGER {fn} ON tasks; DROP FUNCTION {fn}()")
    assert owner(task).json()["title"]=="Live" and owner(versions).json()["total"]==1
    assert same(owner,old,v+"/preview")["plan_hash"]==plan["plan_hash"]
    assert owner(v+"/restore",body=restore(plan)).json()["version"]["sequence"]==3
    print("ok • fault injected after write rolls back content, version counter, saved objects and both checkpoints")

    # The successful restore changed the base. Compare against the new
    # state and supply genuinely current preconditions to every fault trial.
    validated=owner(v+"/preview").json()
    assert validated["changes"]["total"]==0 and validated["can_restore"]
    oid=int(sql(f"SELECT object_id FROM project_version_entities WHERE version_id={int(v.split('/')[-1])} AND kind='task'"))
    original=sql(f"SELECT encode(payload,'hex') FROM project_version_objects WHERE id={oid}")
    assert bytes.fromhex(original).startswith(b"\x1f\x8b")
    sql(f"UPDATE project_version_objects SET payload=decode('abc123','hex') WHERE id={oid}")
    try:
        assert owner(v+"/preview",code=409).json()["detail"]=="project_version_corrupt"
        owner(v+f"/entities/task/{tid}",code=409)
        owner(v+"/restore",body=restore(validated),code=409)
        assert owner(versions,body=save("Avoid damaged object"),code=409).json()["detail"]=="project_version_corrupt"
        assert owner(versions).json()["total"]==3
    finally:
        sql(f"UPDATE project_version_objects SET payload=decode('{original}','hex') WHERE id={oid}")
    # Even a byte-identical object can never be borrowed from another
    # project. The entry must remain in the result and fail validation.
    for field,value in [('project_id',str(-p)),('encoding',"'bad'")]:
        original_value=sql(f"SELECT {field} FROM project_version_objects WHERE id={oid}")
        assert original_value in (str(p),'gzip')
        sql(f"UPDATE project_version_objects SET {field}={value} WHERE id={oid}")
        try:
            assert owner(v+"/preview",code=409).json()["detail"]=="project_version_corrupt"
            owner(v+f"/entities/task/{tid}",code=409)
            owner(v+"/restore",body=restore(validated),code=409)
            assert owner(versions).json()["total"]==3
        finally:
            sql(f"UPDATE project_version_objects SET {field}='{original_value}' WHERE id={oid}")
    assert owner(v+"/preview").json()["plan_hash"]==validated["plan_hash"]
    print("ok • foreign and unsupported objects cannot be read or restored")
    print("ok • gzip corruption reported consistently without partial restore or unsafe deduplication")



def conflicts(go,base,accounts):
    (uid,_,token,_),(other,login,t2,_) = accounts
    owner,old,reader=client(base,token),client(go,token),client(base,t2)
    p=owner("/projects",body={"title":"Conflicts"},code=201).json()["id"]
    parent,versions=f"/projects/{p}",f"/projects/{p}/versions"
    foreign=reader("/projects",body={"title":"Private"},code=201).json()["id"]
    tid=owner(parent+"/tasks",body={"title":"Validate"},code=201).json()["id"]
    owner(parent+"/users",body={"permission":0,"username":login["username"]},code=201)
    owner(f"/tasks/{tid}/assignees",body={"user_id":other},code=201)
    code="X"+str(p)
    label=int(sql(f"INSERT INTO labels(title,created_by_id,created,updated) VALUES('private label',{other},now(),now()) RETURNING id"))
    sql(f"""INSERT INTO label_tasks(label_id,task_id,created) VALUES({label},{tid},now());
        UPDATE projects SET identifier='{code}' WHERE id={p}""")
    v=versions+"/"+str(old(versions,body=save("Checkpoint")).json()["id"])
    sql(f"""DELETE FROM label_tasks WHERE task_id={tid};
        UPDATE projects SET identifier='' WHERE id={p};
        UPDATE projects SET identifier='{code}' WHERE id={foreign}""")
    owner(parent+"/users/"+login["username"],method="DELETE",code=204)
    review=same(owner,old,v+"/preview")
    expected={"project_version_identifier_unavailable","project_version_assignee_unavailable","project_version_label_unavailable"}
    assert {c["code"] for c in review["conflicts"]}==expected
    assert "private label" not in repr(review)
    owner(v+"/restore",body=restore(review),code=409)
    sql(f"DELETE FROM labels WHERE id={label}")
    review=same(owner,old,v+"/preview")
    assert any(c["code"]=="project_version_label_missing" for c in review["conflicts"])
    assert owner(versions).json()["total"]==1
    assert reader(f"/projects/{foreign}").json()["identifier"]==code
    print("ok • conflicting identifier, revoked assignment, private and missing labels match .81 without disclosing names")

    # A true hard-deletion is distinct from a soft-delete. A re-created
    # calendar task needs the old global ID but a fresh project index.
    p=owner("/projects",body={"title":"Missing task"},code=201).json()["id"]
    parent,versions=f"/projects/{p}",f"/projects/{p}/versions"
    tid=owner(parent+"/tasks",body={"title":"Recreate"},code=201).json()["id"]
    task=f"/tasks/{tid}"
    before=sql(f"SELECT uid FROM tasks WHERE id={tid}")
    v=versions+"/"+str(old(versions,body=save("Before maintenance")).json()["id"])
    sql(f"DELETE FROM task_positions WHERE task_id={tid}; DELETE FROM task_buckets WHERE task_id={tid}; DELETE FROM tasks WHERE id={tid}")
    preview=same(owner,old,v+"/preview")
    assert preview["summary"]["added_tasks"]==1
    restored=owner(v+"/restore",body=restore(preview)).json()
    assert restored["verified"] and restored["id_map"]["tasks"][str(tid)]==tid
    assert owner(task).json()["index"]==2
    assert sql(f"SELECT uid FROM tasks WHERE id={tid}")==before
    print("ok • recreation of missing task preserves URL, calendar UID and monotonic project index")


if __name__=="__main__":
    with identity["servers"](compass_schema=True) as (go,base):
        accounts=[drive["acl"]["register"](base) for _ in range(2)]
        checks(go,base,accounts)
        rollover(go,base,accounts)
        with drive["local_server"](0) as (service,root):
            media(service,root,accounts)
        guards(go,base,accounts)
        conflicts(go,base,accounts)
