"""One private identity-DB sweep. Never enable both old and new cleanup jobs."""
from contextlib import contextmanager, ExitStack
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import runpy
import socket
import subprocess
import time

fixtures=runpy.run_path(str(Path(__file__).with_name("interop.py")))
sql,identity,project,task,client,drive=(fixtures[k] for k in ("sql","identity","project","task","client","drive"))
restore=fixtures["fixtures"]["restore"]


def guard(projects):
    assert sql("SELECT current_database()")=="identity"
    ids=",".join(str(int(p)) for p in projects)
    assert ids and sql(f"SELECT count(*) FROM tasks WHERE deleted_at<now()-interval '30 days' AND project_id NOT IN({ids})")=="0"


@contextmanager
def worker(root,projects):
    guard(projects)
    binary=identity["ROOT"]/"server/target"/os.environ.get("ASTERING_TEST_PROFILE","debug")/"astering"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        listen=f"127.0.0.1:{sock.getsockname()[1]}"
    env={
        "DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity",
        "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
        "ASTERING_FILES_BASEPATH":str(root),
        "ASTERING_SERVICE_INTERFACE":listen,
        "ASTERING_SERVICE_PUBLICURL":identity["ORIGIN"]+"/",
        "ASTERING_JOBS_TASK_EXPIRY":"1",
    }
    process=subprocess.Popen([binary],env=env,stdout=subprocess.DEVNULL)
    try:
        identity["wait_for_service"](f"http://{listen}/api")
        assert process.poll() is None
        yield
    finally:
        process.terminate()
        process.wait(timeout=10)


def await_empty(project):
    for _ in range(50):
        if sql(f"SELECT count(*) FROM tasks WHERE project_id={project}")=="0":
            return
        time.sleep(.1)
    raise RuntimeError("The test sweep failed to reach this project")


def checks():
    with ExitStack() as stack:
        with identity["servers"]() as (go,server):
            assert sql("SELECT current_database()")=="identity"
            uid,_,token,_=drive["acl"]["register"](server)
            base,root=stack.enter_context(drive["local_server"](0))
            old,owner=client(go,token),client(base,token)
            ps=[project(owner,name) for name in ("Gone","History","Damaged","Undo","Batch","Fault")]
            gone,history,damaged,undo,batch,fault=ps
            guard(ps)
            t=task(owner,gone)
            recent=task(owner,gone)
            retained=task(old,history)
            pinned=task(owner,damaged)
            revived=task(owner,undo)
            rollback=task(owner,fault)
            image=drive["png"]()
            file=owner("/drive/files",files={"file":("keep.png",image)}).json()["file_id"]
            owner(f"/drive/files/{file}/attach",body={"revision":1,"task_id":t})
            def attached(p,tid):
                signed=fixtures["guest"](base,owner,p,1)
                return signed(f"/tasks/{tid}/attachments",files={"files":("drop.png",image)},
                              code=201).json()["success"][0]["file"]["id"]
            temp=attached(gone,t)
            safe=attached(fault,rollback)
            ver=old(f"/projects/{history}/versions",body=fixtures["save"]("Restore")).json()["id"]
            saved=owner(f"/projects/{damaged}/versions",body=fixtures["save"]("Missing pin")).json()["id"]
            version=f"/projects/{history}/versions/{ver}"
            for target in [t,recent,retained,pinned,revived,rollback]:
                owner(f"/tasks/{target}",method="DELETE",code=204)
            assert all((root/str(f)).exists() for f in (file,safe,temp))
        # The old process has stopped. All test rows now belong only to new
        # processes. The Rust application above has no expiry flag.
        marker=f"expiry_probe_{fault}"
        ids=",".join(map(str,ps))
        try:
            sql(f"""BEGIN;
                INSERT INTO task_comments(author_id,comment,task_id,created,updated)
                    SELECT {uid},'Keep if recoverable',id,now(),now() FROM tasks WHERE project_id IN({ids});
                INSERT INTO reactions(entity_kind,entity_id,value,user_id,created)
                    SELECT 1,id,'ok',{uid},now() FROM task_comments WHERE task_id={t};
                INSERT INTO task_unread_statuses(task_id,user_id) VALUES({t},{uid}) ON CONFLICT DO NOTHING;
                INSERT INTO task_routine_checkins(task_id,local_date,timezone,completed_at,completed_by_id)
                    VALUES({t},current_date,'UTC',now(),{uid}),({retained},current_date,'UTC',now(),{uid});
                INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
                    VALUES({recent},{t},'subtask',{uid},now());
                INSERT INTO time_entries(task_id,start_time,end_time,user_id,created,updated)
                    VALUES({t},now()-interval '1 hour',now(),{uid},now(),now());
                UPDATE tasks SET deleted_at=now()-interval '31 days' WHERE project_id IN({ids}) AND id<>{recent};
                UPDATE tasks SET deleted_at=now()-interval '29 days 23 hours' WHERE id={recent};
                DELETE FROM project_version_task_refs WHERE task_id={pinned} AND version_id={saved};
                INSERT INTO tasks(title,project_id,index,created_by_id,created,updated,deleted_at)
                    SELECT 'Extra',{batch},n,{uid},now(),now(),now()-interval '31 days' FROM generate_series(1,520)n;
                CREATE FUNCTION {marker}() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NULL; END$$;
                CREATE TRIGGER {marker} BEFORE DELETE ON tasks FOR EACH ROW WHEN(OLD.id={rollback}) EXECUTE FUNCTION {marker}();
                COMMIT;""")
            comment_id=int(sql(f"SELECT id FROM task_comments WHERE task_id={t}"))
            def hold():
                sql(f"BEGIN; SELECT id FROM projects WHERE id={undo} FOR UPDATE; SELECT pg_sleep(3); "
                    f"UPDATE tasks SET deleted_at=NULL WHERE id={revived}; COMMIT;")
            with ThreadPoolExecutor(max_workers=1) as pool:
                change=pool.submit(hold)
                fixtures["until_locked"](undo)
                with worker(root,ps),worker(root,ps):
                    await_empty(batch)
                    change.result()
                    assert sql(f"SELECT count(*) FROM tasks WHERE project_id={gone}")=="1"
                    assert sql(f"SELECT count(*) FROM tasks WHERE id IN({revived},{recent},{retained},{pinned},{rollback})")=="5"
            assert not (root/str(temp)).exists()
            assert owner(f"/drive/files/{file}/download").content==image
            assert sql(f"SELECT count(*) FROM task_routine_checkins WHERE task_id={t}")=="0"
            assert sql(f"SELECT count(*) FROM task_unread_statuses WHERE task_id={t}")=="0"
            assert sql(f"SELECT count(*) FROM task_relations WHERE other_task_id={t}")=="0"
            assert sql(f"SELECT count(*) FROM reactions WHERE entity_kind=1 AND entity_id={comment_id}")=="0"
            assert sql(f"SELECT count(*) FROM task_comments WHERE task_id={t}")=="0"
            assert sql(f"SELECT count(*) FROM time_entries WHERE task_id={t}")=="1"
            print("ok • 30-day cutoff, two workers over 520 tasks, related cleanup, owner data and recorded time retained")
            assert owner(f"/tasks/{revived}").json()["id"]==revived
            assert sql(f"SELECT count(*) FROM task_comments WHERE task_id={revived}")=="1"
            assert (root/str(safe)).read_bytes()==image
            assert sql(f"SELECT count(*) FROM task_attachments WHERE task_id={rollback}")=="1"
            assert sql(f"SELECT count(*) FROM task_comments WHERE task_id={rollback}")=="1"
            assert sql(f"SELECT count(*) FROM task_comments WHERE task_id={pinned}")=="1"
            print("ok • locked restore wins, missing history pin fails closed, aborted database delete never unlinks")
            preview=owner(version+"/preview").json()
            receipt=owner(version+"/restore",body=restore(preview)).json()
            assert receipt["verified"] and owner(f"/tasks/{retained}").json()["id"]==retained
            assert sql(f"SELECT count(*) FROM task_routine_checkins WHERE task_id={retained}")=="1"
            assert sql(f"SELECT count(*) FROM task_comments WHERE task_id={retained}")=="1"
            print("ok • a saved .81 project survives expiry and restores the original task ID with comments and check-ins")
            sql(f"DROP TRIGGER {marker} ON tasks; DROP FUNCTION {marker}(); "
                f"INSERT INTO project_version_task_refs(project_id,version_id,task_id) VALUES({damaged},{saved},{pinned})")
            owner(f"/projects/{damaged}/versions/{saved}",method="DELETE",body={"confirm_name":"Missing pin"},code=204)
            with worker(root,ps):
                await_empty(fault)
                await_empty(damaged)
                for _ in range(25):
                    if not (root/str(safe)).exists():
                        break
                    time.sleep(.1)
            assert not (root/str(safe)).exists()
            assert owner(f"/tasks/{revived}").json()["id"]==revived
            assert owner(f"/tasks/{retained}").json()["id"]==retained
            print("ok • retry after fault and removal of the final checkpoint releases only expired tasks")
        finally:
            sql(f"""BEGIN;
                DROP TRIGGER IF EXISTS {marker} ON tasks; DROP FUNCTION IF EXISTS {marker}();
                UPDATE tasks SET deleted_at=now() WHERE project_id IN({ids}) AND deleted_at<now()-interval '30 days';
                INSERT INTO project_version_task_refs(project_id,version_id,task_id)
                    SELECT {damaged},{saved},{pinned} WHERE EXISTS(SELECT FROM project_versions WHERE id={saved})
                        AND NOT EXISTS(SELECT FROM project_version_task_refs WHERE version_id={saved} AND task_id={pinned});
                COMMIT;""")


if __name__=="__main__":
    checks()
