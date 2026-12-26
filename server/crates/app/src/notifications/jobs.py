"""Restart and migration tests. Own temporary tables in the lab identity DB only."""
from contextlib import contextmanager
import os
from pathlib import Path
import runpy
import socket
import subprocess
import tempfile
import time

drive=runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]
server=identity["ROOT"]/"server"
base=server/"migrations"
up=(base/"0001_reminders.up.sql").read_text()
down=(base/"0001_reminders.down.sql").read_text()


@contextmanager
def worker(missing=False):
    binary=server/"target"/os.environ.get("ASTERING_TEST_PROFILE","debug")/"astering"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        listen=f"127.0.0.1:{sock.getsockname()[1]}"
    with tempfile.TemporaryDirectory() as temp:
        env={
            "DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity",
            "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
            "ASTERING_FILES_BASEPATH":temp,
            "ASTERING_SERVICE_INTERFACE":listen,
            "ASTERING_SERVICE_PUBLICURL":identity["ORIGIN"]+"/",
            "ASTERING_JOBS_REMINDERS":"1",
        }
        process=subprocess.Popen([binary],env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        try:
            if missing:
                output,_=process.communicate(timeout=5)
                assert process.returncode==1 and b"0001_reminders.up.sql" in output
                yield None
            else:
                api=f"http://{listen}/api"
                identity["wait_for_service"](api)
                assert process.poll() is None
                yield api
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=10)


def await_scan():
    for _ in range(25):
        if sql("SELECT through_at > now()-interval '10 seconds' FROM astering_reminder_state")=="t":
            return
        time.sleep(0.25)
    raise RuntimeError("no successful reminder scan")


def checks(owner,reader,ids):
    uid,token=owner[0],owner[2]
    rid=reader[0]
    due,period,completed,paused,done,deleted,future,archived,legacy=ids
    # Start the forced failure inside the first page, not an earlier empty
    # minute which is intentionally committed independently.
    sql(f"UPDATE astering_reminder_state SET through_at=(SELECT min(reminder)-interval '1 second' FROM task_reminders WHERE task_id={due})")
    before=sql("SELECT through_at FROM astering_reminder_state")
    sql("""ALTER TABLE astering_reminder_receipts ADD CONSTRAINT lab_failure CHECK(false) NOT VALID""")
    with worker():
        time.sleep(0.65)
    assert before==sql("SELECT through_at FROM astering_reminder_state")
    assert sql(f"SELECT count(*) FROM notifications WHERE name='task.reminder' AND notifiable_id={uid}")=="1"
    sql("ALTER TABLE astering_reminder_receipts DROP CONSTRAINT lab_failure; UPDATE astering_reminder_state SET through_at=now()-interval '4 minutes'")
    print("ok • interrupted receipt transaction rolls back schedule and user-visible inbox")

    with worker() as one,worker():
        await_scan()
        inbox=client(one,token)("/notifications").json()["items"]
        reminders=[r["notification"] for r in inbox if r["name"]=="task.reminder"]
        assert sorted(r["task"]["id"] for r in reminders)==sorted([due,period,legacy])
        assert all(r["reminder_key"].startswith("reminder:") and r["reminder_trigger_at"] for r in reminders)
        assert sql(f"SELECT count(*) FROM notifications WHERE name='task.reminder' AND notifiable_id={rid}")=="3"
        assert sql(f"SELECT count(*) FROM astering_reminder_receipts WHERE task_id IN ({due},{period},{legacy})")=="3"
        assert sql(f"SELECT count(*) FROM astering_reminder_receipts WHERE task_id IN ({completed},{paused},{done},{deleted},{future},{archived})")=="0"
        assert sql(f"SELECT count(*) FROM notifications WHERE notifiable_id={uid} AND name='task.reminder' AND (notification->>'legacy')::boolean")=="1"
    print("ok • two workers, explicit and current-period triggers, legacy handoff, completion and archive exclusions")

    sql(f"""DELETE FROM notifications WHERE name='task.reminder' AND notifiable_id={uid};
        UPDATE astering_reminder_state SET through_at=now()-interval '3 minutes';
        UPDATE task_reminders SET reminder=now()-interval '2 seconds' WHERE task_id={future};
        UPDATE users SET status=2 WHERE id={rid}""")
    try:
        with worker():
            await_scan()
            assert sql(f"SELECT count(*) FROM notifications WHERE name='task.reminder' AND notifiable_id={uid}")=="1"
            assert sql(f"SELECT count(*) FROM notifications WHERE name='task.reminder' AND notifiable_id={rid}")=="3"
    finally:
        sql(f"UPDATE users SET status=0 WHERE id={rid}")
    print("ok • ledger suppresses replay after inbox clearance and restart, disabled recipient does not receive new alarms")


if __name__=="__main__":
    # This gate verifies the lab bridge, container address, disabled egress,
    # temporary .81 and candidate servers and exact database before any DDL.
    with identity["servers"]() as (go,api):
        owner,reader=[drive["acl"]["register"](api) for _ in range(2)]
        service=client(api,owner[2])
        project=service("/projects",body={"title":"Scheduled"},code=201).json()["id"]
        past=service("/projects",body={"title":"Archived"},code=201).json()["id"]
        service(f"/projects/{project}/users",body={"username":reader[1]["username"],"permission":0},code=201)
        client(api,reader[2])(f"/subscriptions/project/{project}",method="POST",code=201)
        ids=[int(service(f"/projects/{past if n==7 else project}/tasks",
            body={"title":"Job "+str(n)},code=201).json()["id"]) for n in range(9)]
        due,period,completed,paused,done,deleted,future,archived,legacy=ids
        sql(f"""INSERT INTO task_routines(task_id,enabled,timezone,created,updated,reset_hour,reset_minute,paused)
            SELECT n,true,'UTC',now(),now(),extract(hour FROM now()+interval '4 hours')::integer,
                extract(minute FROM now())::integer,n={paused}
            FROM unnest(ARRAY[{period},{completed},{paused}]) AS k(n)""")
        path=f"/tasks/{completed}/routine"
        cfg=service(path).json()
        service(path+"/check-in",body={"date":cfg["date"],"revision":cfg["revision"],"completed":True})
    # Ensure no live legacy scheduler remains when the dedicated tests run.
    if sql("SELECT current_database()")!="identity" or sql("SELECT to_regclass('astering_reminder_state') IS NULL")!="t":
        raise RuntimeError("expected unmigrated isolated identity database")
    with worker(missing=True):
        pass
    print("ok • explicit opt-in fails startup before migration; default service remains available")
    sql("BEGIN;\n"+up+"\nCOMMIT;")
    try:
        sql(f"""UPDATE users SET email_reminders_enabled=false WHERE id={owner[0]};
            UPDATE projects SET is_archived=true WHERE id={past};
            UPDATE tasks SET done=true WHERE id={done};
            UPDATE tasks SET deleted_at=now() WHERE id={deleted};
            INSERT INTO task_reminders(task_id,reminder,created)
             SELECT n,date_trunc('minute',now())-interval '12 seconds',now()
             FROM unnest(ARRAY[{due},{due},{done},{deleted},{archived},{legacy}]) AS k(n);
            INSERT INTO task_reminders(task_id,reminder,created) VALUES({future},now()+interval '1 hour',now());
            INSERT INTO task_reminders(task_id,reminder,created,relative_to,relative_period)
             SELECT n,timestamp '0001-01-01',now(),'routine_period_end',-14420
             FROM unnest(ARRAY[{period},{completed},{paused}]) AS k(n);
            INSERT INTO notifications(name,notifiable_id,project_id,created,notification)
             SELECT 'task.reminder',{owner[0]},{project},now(),jsonb_build_object('task',jsonb_build_object('id',{legacy}),
                'reminder_key','reminder:'||id,'reminder_trigger_at',reminder AT TIME ZONE 'UTC','legacy',true)
             FROM task_reminders WHERE task_id={legacy};
            UPDATE astering_reminder_state SET through_at=now()-interval '3 minutes'""")
        checks(owner,reader,ids)
    finally:
        sql("BEGIN;\n"+down+"\nCOMMIT;")
    with identity["servers"]() as (go,_):
        body=client(go,owner[2])("/notifications").json()
        assert any(e["name"]=="task.reminder" and e["notification"]["task"]["id"]==future for e in body["items"])
    print("ok • additive migration rolled back, .81 can still read scheduled notifications")
