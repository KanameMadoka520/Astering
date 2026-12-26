"""One-off scheduler checks against synthetic .81 rows in the identity DB."""
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
import os
import runpy
import socket
import subprocess
import tempfile
import time

fixtures=runpy.run_path(str(Path(__file__).with_name("interop.py")))
identity,sql,client=fixtures["identity"],fixtures["sql"],fixtures["client"]
zone=timezone(timedelta(hours=8))


@contextmanager
def worker():
    binary=identity["ROOT"]/"server/target"/os.environ.get("ASTERING_TEST_PROFILE","debug")/"astering"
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
            "ASTERING_SERVICE_TIMEZONE":"Asia/Shanghai",
            "ASTERING_JOBS_PROJECT_VERSIONS":"1",
        }
        process=subprocess.Popen([binary],env=env,stdout=subprocess.DEVNULL)
        try:
            api=f"http://{listen}/api"
            identity["wait_for_service"](api)
            assert process.poll() is None
            yield api
        finally:
            process.terminate()
            process.wait(timeout=10)


def await_scan(ids):
    for _ in range(35):
        if sql(f"SELECT count(*) FROM project_version_schedules WHERE project_id IN({ids}) AND next_run_at<=now()")=="0":
            return
        time.sleep(.15)
    raise RuntimeError("no successful daily history scan")


def checks():
    projects=[]
    with identity["servers"]() as (go,base):
        account=fixtures["drive"]["acl"]["register"](base)
        owner,old=client(base,account[2]),client(go,account[2])
        for name in ("Daily","Disabled","Unchanged","Archived","Broken file"):
            p=owner("/projects",body={"title":name},code=201).json()["id"]
            projects.append(p)
            owner(f"/projects/{p}/tasks",body={"title":"First"},code=201)
        daily,disabled,unchanged,archived,broken=projects
        path=f"/projects/{daily}/versions"
        manual=old(path,body=fixtures["save"]("Manual")).json()
        old(f"/projects/{unchanged}/versions",body=fixtures["save"]("Unchanged"))
        for n in range(30):
            owner(path,body=fixtures["save"](f"History {n}"))
        # Reclassify real compressed snapshots to simulate one month of use.
        sql(f"""UPDATE project_versions SET kind='daily',created_by_id=0,request_id='day-'||sequence
            WHERE project_id={daily} AND id<>{manual["id"]};
            UPDATE projects SET title='New day' WHERE id={daily};
            UPDATE projects SET is_archived=true WHERE id={archived};
            UPDATE projects SET background_file_id=999999999 WHERE id={broken}""")
        assert owner(path).json()["total"]==31
    # The .81 process is now stopped. Never run both schedulers together.
    ids=",".join(str(p) for p in projects)
    try:
        sql(f"""INSERT INTO project_version_schedules(project_id,next_run_at)
            SELECT id,now()-interval '7 days' FROM projects WHERE id IN({ids}) AND id<>{disabled}""")
        with worker() as base,worker():
            owner=client(base,account[2])
            await_scan(ids)
            data=owner(path+"?per_page=100").json()
            assert data["total"]==31
            assert data["items"][-1]["id"]==manual["id"]
            assert data["items"][-2]["sequence"]==3
            latest=data["items"][0]
            assert latest["sequence"]==32 and latest["kind"]=="daily"
            assert latest["created_by"]=={"id":0,"username":"","name":""}
            assert latest["name"]==datetime.now(zone).date().isoformat()
            cfg=owner(path+"/schedule").json()
            assert cfg["time_zone"]=="Asia/Shanghai"
            target=datetime.fromisoformat(cfg["next_run_at"].replace("Z","+00:00")).astimezone(zone)
            assert target.date()==datetime.now(zone).date()+timedelta(days=1) and target.hour==3
            print("ok • multi-instance late run catches up once, 03:00 local, keeps 30 daily saves plus manual")
            for p,n in [(unchanged,1),(archived,0),(disabled,0),(broken,0)]:
                assert owner(f"/projects/{p}/versions").json()["total"]==n
            assert sql(f"SELECT next_run_at BETWEEN now()+interval '13 minutes' AND now()+interval '16 minutes' FROM project_version_schedules WHERE project_id={broken}")=="t"
            assert sql(f"SELECT count(*) FROM project_version_counters WHERE project_id={broken}")=="0"
            print("ok • archived, disabled and unchanged skipped, missing original deferred by 15 minutes without partial writes")
        sql(f"""UPDATE projects SET title='Same day revision' WHERE id={daily};
            UPDATE project_version_schedules SET next_run_at=now()-interval '5 seconds' WHERE project_id={daily};""")
        with worker() as base:
            await_scan(ids)
            owner=client(base,account[2])
            assert owner(path).json()["items"][0]==latest
            owner(path+"/schedule",method="PUT",body={"enabled":False})
        print("ok • same-day duplicate suppression survives restart and subsequent edits")
    finally:
        sql(f"DELETE FROM project_version_schedules WHERE project_id IN({ids})")
    with identity["servers"]() as (go,base):
        old=client(go,account[2])
        assert old(path).json()["items"][0]["id"]==latest["id"]
        assert old(path+"/"+str(latest["id"])+"/preview").json()["target_hash"]==latest["content_hash"]
        print("ok • old binary reads the generated daily version after workers stop")


if __name__=="__main__":
    checks()
