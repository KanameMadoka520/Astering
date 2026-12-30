"""Account retirement with an isolated schema and an empty file store.
No production DB, pre-existing accounts, external mail or network services.
"""
from contextlib import contextmanager
from pathlib import Path
import json
import os
import runpy
import secrets
import subprocess
import tempfile
import time
import uuid

src=Path(__file__).resolve().parents[1]
fixture=runpy.run_path(str(src/"projects/eraser/interop.py"))
drive,identity,client,project,task,save=[fixture[k] for k in ("drive","identity","client","project","task","save")]
local=runpy.run_path(str(src/"system/interop.py"))["local"]
schema="retire_"+secrets.token_hex(8)
migrations=src.parents[2]/"migrations"


def sql(query):
    return drive["sql"](f"SET search_path TO {schema}; "+query)


@contextmanager
def isolated(root):
    # The helper checks Docker's internal network, PG address and DB name.
    with identity["servers"]():
        assert drive["sql"]("SELECT to_regclass('public.astering_account_cleanup') IS NULL")=="t"
    original=drive["sql"]
    original(f"CREATE SCHEMA {schema}")
    try:
        sql("""DO $$
            DECLARE t text; seq text;
            BEGIN
              FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'astering_%' LOOP
                EXECUTE format('CREATE TABLE %I (LIKE public.%I INCLUDING ALL)',t,t);
                IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name=t
                    AND column_name='id' AND column_default LIKE 'nextval%') THEN
                   seq:=t||'_test_seq';
                   EXECUTE format('CREATE SEQUENCE %I OWNED BY %I.id',seq,t);
                   EXECUTE format('ALTER TABLE %I ALTER COLUMN id SET DEFAULT nextval(%L)',t,seq);
                END IF;
              END LOOP;
            END $$;""")
        assert sql("SELECT current_schema()")==schema
        for change in ("0013_compass_audience", "0014_wellness", "0015_wellness_rest"):
            body = (migrations/f"{change}.up.sql").read_text().replace("public.", "")
            sql("BEGIN;" + body + " COMMIT;")
        url=f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity?options=-csearch_path%3D{schema}"
        def service(*,worker=False,fail=False,versions=False):
            return local(root,fail=fail,DATABASE_URL=url,ASTERING_JOBS_ACCOUNT_EXPIRY="1" if worker else "0",
                         ASTERING_JOBS_PROJECT_VERSIONS="1" if versions else "0")
        yield service
    finally:
        original(f"SET client_min_messages=warning; DROP SCHEMA {schema} CASCADE")


def migration(action):
    body=(migrations/f"0002_account_cleanup.{action}.sql").read_text()
    sql("BEGIN;"+body+" COMMIT;")


def wait(condition):
    for _ in range(50):
        if sql("SELECT "+condition)=="t":
            return
        time.sleep(.1)
    raise RuntimeError("scheduled account fixture was not processed")


def checks(root,service):
    with service(worker=True,fail=True):
        pass
    migration("up")
    with service() as initial:
        a,b,c=[drive["acl"]["register"](initial) for _ in range(3)]
    with service() as base:
        d,e,f=[drive["acl"]["register"](base) for _ in range(3)]
        assert sql("SELECT COUNT(*) FROM users")=="6"
        uid,login,token,_=a
        other,blocked,sole,disabled,retry=[n[0] for n in (b,c,d,e,f)]
        owner,partner,shared,leader,_,fault=[client(base,n[2]) for n in (a,b,c,d,e,f)]
        user="/user/deletion/request"
        assert client(base,None)("/info").json()["user_deletion_enabled"]
        print("ok • private schema only; jobs off by default, missing migration rejects startup")

        direct=project(shared)
        shared(f"/projects/{direct}/users",body={"username":b[1]["username"],"permission":1},code=201)
        assert shared(user,body={"password":c[1]["password"]},code=409).json()["code"]==1051
        team=leader("/teams",body={"name":"Keep administration"},code=201).json()["id"]
        assert leader(user,body={"password":d[1]["password"]},code=409).json()["code"]==1053
        assert partner(f"/projects/{direct}").json()["id"]==direct
        print("ok • requests disclose how to resolve project and sole team-admin blockers without privilege escalation")

        p=project(owner)
        child=project(owner,"Private child",p)
        tid=task(owner,child)
        kept=project(partner,"Shared source")
        shared_task=task(partner,kept)
        partner(f"/projects/{kept}/users",body={"username":login["username"],"permission":1},code=201)
        fault_project=project(fault)
        fault_task=task(fault,fault_project)
        bot=owner("/user/bots",body={"username":"bot-"+secrets.token_hex(7)},code=201).json()["id"]
        owner("/notes",body={"title":"Remove one user's private material"},code=201)
        owner("/compass/spaces",body={"title":"Private","theme":"solar"},code=201)
        for obj,slug in ((owner,"retired"),(partner,"stays")):
            draft={**obj("/showcase/settings").json()["draft"],"slug":slug,"content":"{{schedule}}","weekdays":list(range(7))}
            obj("/showcase/publish",body=draft)
        visitor=client(base,None)
        assert visitor("/public/retired").ok
        image=drive["png"]()
        def mount(actor,target):
            fid=actor("/drive/files",files={"file":("proof.png",image)}).json()["file_id"]
            actor(f"/drive/files/{fid}/attach",body={"revision":1,"task_id":target})
            return fid
        deleted=mount(owner,tid)
        retained=mount(owner,shared_task)
        daily=project(partner,"Historical reference")
        daily_task=task(partner,daily)
        partner(f"/projects/{daily}/users",body={"username":login["username"],"permission":1},code=201)
        first=mount(owner,daily_task)
        daily_aid=sql(f"SELECT id FROM task_attachments WHERE task_id={daily_task} AND file_id={first}")
        path=f"/projects/{daily}/versions"
        partner(path,body=save("Retired owner's reference"))
        rollback=mount(fault,fault_task)
        aid=sql(f"SELECT id FROM task_attachments WHERE task_id={shared_task} AND file_id={retained}")
        version=partner(f"/projects/{kept}/versions",body=save("Retain the original")).json()
        sql(f"""INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created)
                    VALUES({uid},'{uuid.uuid4()}',{deleted},now());
            INSERT INTO task_routine_checkins(task_id,local_date,timezone,completed_at,completed_by_id)
                    VALUES({shared_task},current_date,'UTC',now(),{uid})""")
        # Cross both pagination boundaries, including an old temporary
        # upload with missing bytes. Each task remains owned by this schema.
        sql(f"""WITH media AS (
            INSERT INTO files(name,mime,size,created,created_by_id)
            SELECT 'legacy','text/plain',7,now(),{uid} FROM generate_series(1,130)
            RETURNING id), managed AS (
            INSERT INTO drive_files(file_id,owner_id,category,pinned,revision,purging)
            SELECT id,{uid},'',false,1,false FROM media WHERE id%2=0)
            INSERT INTO task_attachments(task_id,file_id,created,created_by_id)
            SELECT {tid},id,now(),{uid} FROM media;
            WITH media AS (
            INSERT INTO files(name,mime,size,created,created_by_id)
            SELECT 'legacy','text/plain',7,now(),{uid} FROM generate_series(1,70)
            RETURNING id)
            INSERT INTO drive_files(file_id,owner_id,category,pinned,revision,purging)
            SELECT id,{uid},'',false,1,false FROM media""")
        for user_id in (uid,other,disabled):
            for folder in (".tcymc-ai",".tcymc-bark"):
                (root/folder).mkdir(exist_ok=True)
                (root/folder/f"{user_id}.enc").write_bytes(b"fixture")
        life=root/".tcymc-ai"/"conversations"
        mailbox=life/str(uid)
        mailbox.mkdir(parents=True,exist_ok=True)
        other_file=root/".tcymc-ai"/f"{other}.enc"
        (mailbox/"unsafe").symlink_to(other_file)

        sql(f"""INSERT INTO astering_wellness_settings(user_id) VALUES ({uid}),({other});
            INSERT INTO astering_wellness_shares(owner_id,viewer_id)
                VALUES ({uid},{other}),({other},{uid}),({other},{disabled});
            INSERT INTO astering_wellness_entries(owner_id,client_id,kind,logged_at,local_day)
                VALUES ({uid},'{uuid.uuid4()}','lunch',now(),current_date),
                       ({other},'{uuid.uuid4()}','lunch',now(),current_date);
            INSERT INTO astering_wellness_photos(entry_id,content)
                SELECT id,decode('ffd8ffd9','hex') FROM astering_wellness_entries;
            INSERT INTO astering_wellness_comments(entry_id,initiator_id,client_id,kind,body,entry_revision)
                SELECT id,CASE WHEN owner_id={uid} THEN {other} ELSE {uid} END,
                       CASE WHEN owner_id={uid} THEN '{uuid.uuid4()}' ELSE '{uuid.uuid4()}' END::uuid,
                       'text','Cross-account fixture',revision FROM astering_wellness_entries;
            INSERT INTO astering_wellness_comments(entry_id,initiator_id,client_id,kind,body,entry_revision)
                SELECT id,{other},'{uuid.uuid4()}','text','Retained fixture',revision
                FROM astering_wellness_entries WHERE owner_id={other};""")

        sql(f"""UPDATE users SET deletion_scheduled_at=clock_timestamp()-interval '2 days'
              WHERE id IN ({uid},{blocked},{sole},{retry});
              UPDATE users SET status=2 WHERE id={disabled};
              UPDATE users SET deletion_scheduled_at=clock_timestamp()+interval '2 hours' WHERE id={other};
              ALTER TABLE astering_account_cleanup ADD CONSTRAINT trigger_rollback CHECK(owner_id<>{retry});""")
        assert owner("/user").json()["id"]==uid
        with service(worker=True),service(worker=True):
            wait(f"EXISTS(SELECT FROM astering_account_cleanup WHERE owner_id={uid} AND attempts>0)")
            for i in range(30):
                if visitor("/public/retired",code=None).status_code==404:
                    break
                time.sleep(.1)
        assert sql(f"SELECT count(*) FROM users WHERE id IN({uid},{bot})")=="0"
        assert sql(f"SELECT count(*) FROM projects WHERE id IN({p},{child})")=="0"
        assert sql(f"SELECT count(*) FROM users WHERE id IN({other},{blocked},{sole},{disabled},{retry})")=="5"
        assert sql(f"SELECT count(*) FROM tasks WHERE id={fault_task}")=="1"
        assert (root/str(rollback)).read_bytes()==image
        assert sql(f"SELECT count(*) FROM team_members WHERE user_id={sole} AND team_id={team} AND admin")=="1"
        assert partner(f"/projects/{direct}").ok
        assert sql(f"SELECT count(*) FROM users_projects WHERE user_id={uid}")=="0"
        assert sql(f"SELECT count(*) FROM aster_notes WHERE owner_id={uid}")=="0"
        assert sql(f"SELECT count(*) FROM compass_spaces WHERE owner_id={uid}")=="0"
        assert sql("SELECT owner_id FROM astering_wellness_entries") == str(other)
        assert sql("SELECT user_id FROM astering_wellness_settings") == str(other)
        assert sql("SELECT viewer_id FROM astering_wellness_shares") == str(disabled)
        assert sql("SELECT body FROM astering_wellness_comments") == "Retained fixture"
        assert sql("SELECT count(*) FROM astering_wellness_photos") == "1"
        owner("/user",code=401)
        assert fault("/user").ok
        print("ok • competing workers, ineligible accounts and future schedules preserved, failed marker rolls back all database and disk effects")
        assert (root/str(deleted)).exists() and other_file.exists()
        assert sql(f"SELECT count(*) FROM drive_chat_refs WHERE owner_id={uid}")=="1"
        assert sql(f"SELECT count(*) FROM astering_account_cleanup WHERE owner_id={uid}")=="1"
        # Rollback must refuse to discard the unfinished recovery record.
        command=(migrations/"0002_account_cleanup.down.sql").read_text()
        denied=subprocess.run([*identity["COMPOSE"],"exec","-T","db","psql","-X","-v","ON_ERROR_STOP=1",
            "-U","lab","-d","identity","-qAtc",f"SET search_path TO {schema};BEGIN;{command} COMMIT;"],
            capture_output=True,text=True,check=False)
        assert denied.returncode!=0 and "Finish pending account cleanups before rollback" in denied.stderr
        assert sql(f"SELECT count(*) FROM astering_account_cleanup WHERE owner_id={uid}")=="1"
        visitor("/public/retired",code=404)
        print("ok • unsafe private path retained for recovery, no stale public page, migration rollback refuses an outstanding queue")

        (mailbox/"unsafe").unlink()
        sql("ALTER TABLE astering_account_cleanup DROP CONSTRAINT trigger_rollback; UPDATE astering_account_cleanup SET retry_at=clock_timestamp()")
        with service(worker=True):
            wait(f"NOT EXISTS(SELECT FROM users WHERE id={retry}) AND NOT EXISTS(SELECT FROM astering_account_cleanup)")
        assert sql(f"SELECT count(*) FROM drive_chat_refs WHERE owner_id={uid}")=="0"
        assert not (root/str(deleted)).exists() and not (root/str(rollback)).exists()
        assert (root/str(retained)).read_bytes()==image and other_file.exists()
        assert not mailbox.exists()
        assert sql(f"SELECT count(*) FROM files WHERE created_by_id={uid} AND name='legacy'")=="0"
        for directory in (".tcymc-ai",".tcymc-bark"):
            assert not (root/directory/f"{uid}.enc").exists()
            for user_id in (other,disabled):
                assert (root/directory/f"{user_id}.enc").read_bytes()==b"fixture"
        assert set(json.loads((root/".tcymc-public"/"pages.json").read_bytes()))=={str(other)}
        assert visitor("/public/stays").ok
        print("ok • restart drained pending storage cleanup, exact owner only, suspended account and neighbor settings survive")
        assert partner(f"/tasks/{shared_task}/attachments/{aid}").content==image
        assert sql(f"SELECT count(*) FROM project_version_file_refs WHERE file_id={retained}")=="1"
        assert sql(f"SELECT count(*) FROM task_routine_checkins WHERE task_id={shared_task} AND completed_by_id={uid}")=="1"
        assert sql(f"SELECT count(*) FROM projects WHERE owner_id={uid}")=="0"
        assert sql(f"SELECT count(*) FROM sessions WHERE user_id IN ({uid},{retry})")=="0"
        partner(f"/tasks/{shared_task}/attachments/{aid}",method="DELETE",code=204)
        assert (root/str(retained)).read_bytes()==image
        partner(f"/projects/{kept}/versions/{version['id']}",method="DELETE",
                body={"confirm_name":version["name"]},code=204)
        assert not (root/str(retained)).exists()
        assert sql(f"SELECT count(*) FROM files WHERE id={retained}")=="0"
        print("ok • only the last snapshot pin releases the deleted owner's file after its live attachment is gone")
        partner(f"/tasks/{daily_task}/attachments/{daily_aid}",method="DELETE",code=204)
        assert (root/str(first)).read_bytes()==image
        for n in range(29):
            partner(path,body=save(f"Day {n+2}"))
        sql(f"""UPDATE project_versions SET kind='daily',created_by_id=0,request_id='day-'||sequence
            WHERE project_id={daily};
            UPDATE projects SET title='New day' WHERE id={daily};
            INSERT INTO project_version_schedules(project_id,next_run_at)
            VALUES({daily},now()-interval '1 day')""")
        with service(versions=True):
            wait(f"NOT EXISTS(SELECT FROM files WHERE id={first})")
        assert not (root/str(first)).exists()
        assert partner(path).json()["total"]==30
        assert partner(path).json()["items"][0]["sequence"]==31
        print("ok • automatic rotation released the last file pin and preserved 30 daily snapshots")
        migration("down")
        assert sql("SELECT to_regclass('astering_account_cleanup') IS NULL")=="t"
        print("ok • shared task file, preserved history pins and check-in facts, stale sessions gone, successful migration reversal")


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as temp,isolated(Path(temp)) as service:
        checks(Path(temp),service)
