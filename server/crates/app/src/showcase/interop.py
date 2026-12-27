"""Private-only .81 compatibility tests for public schedule rules and revocation."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
import fcntl
import json
import os
import re
import runpy
import time

drive = runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity, sql, client = drive["identity"], drive["sql"], drive["client"]
settings, preview = "/showcase/settings","/showcase/preview"
publish, unpublish = "/showcase/publish","/showcase/unpublish"
zone = timezone(timedelta(hours=8))


@contextmanager
def old_store(go):
    # The disposable .81 test process uses its own private tmpfs. Never mount
    # a real files directory. Pin the verified one-off container's directory.
    ids = identity["output"]("docker","ps","-q","--filter","label=com.docker.compose.project=astering3-lab",
                             "--filter","label=com.docker.compose.service=baseline",
                             "--filter","label=com.docker.compose.oneoff=True").split()
    box, = [cid for cid in ids if f"http://{identity['address'](cid)}:3456/api" == go]
    pid=int(identity["output"]("docker","inspect","-f","{{.State.Pid}}",box))
    assert pid>1
    fd=os.open(f"/proc/{pid}/root/tmp/files/.tcymc-public",os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        assert int(identity["output"]("docker","inspect","-f","{{.State.Pid}}",box)) == pid
        assert f"http://{identity['address'](box)}:3456/api" == go
        with os.fdopen(os.open(".pages.lock",os.O_RDWR|os.O_NOFOLLOW,dir_fd=fd),"r+b") as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            yield fd
    finally:
        os.close(fd)


def copy_snapshot(go,target,uid,back=False):
    with old_store(go) as fd:
        with os.fdopen(os.open("pages.json",os.O_RDONLY|os.O_NOFOLLOW,dir_fd=fd),"rb") as f:
            stat=os.fstat(f.fileno())
            data=f.read(1024*1024)
            assert set(json.loads(data)) == {str(uid)}
        if not back:
            target.parent.mkdir(mode=0o700,exist_ok=True)
            target.write_bytes(data)
            target.chmod(0o600)
            return
        data=target.read_bytes()
        assert set(json.loads(data)) == {str(uid)}
        # Only the synthetic one-owner state is copied, preserving ownership.
        with os.fdopen(os.open(".pages-lab",os.O_WRONLY|os.O_NOFOLLOW|os.O_CREAT|os.O_EXCL,
                               0o600,dir_fd=fd),"wb") as f:
            os.fchown(f.fileno(),stat.st_uid,stat.st_gid)
            f.write(data)
        os.rename(".pages-lab","pages.json",src_dir_fd=fd,dst_dir_fd=fd)


def projection(r):
    data=identity["normalized"](r)
    page=data.get("page",data)
    page.pop("generated_at")
    # Today's first free slot can start at the evaluation instant.
    for event in page["events"]+page["free"]:
        for key in ["start","end"]:
            event[key]=datetime.fromisoformat(event[key])
    page["free"]=[f for f in page["free"] if f["start"].astimezone(zone).date()>datetime.now(zone).date()]
    if "sources" in data:
        data["sources"].sort(key=lambda s:s["id"])
    return data


def checks(go,base,root,accounts):
    (uid,login,token,_),(other_uid,_,second,_) = accounts
    owner,old,reader,anonymous = client(base,token),client(go,token),client(base,second),client(base,None)
    public = "/public/my-page"
    assert identity["normalized"](owner(settings))==identity["normalized"](old(settings))
    draft={**owner(settings).json()["draft"], "slug":"my-page","content":"{{schedule}}","weekdays":list(range(7))}
    for endpoint in (preview,publish,settings,unpublish):
        anonymous(endpoint,body=draft,code=401)
    anonymous(settings,code=401)
    anonymous(public,code=404)
    for invalid in [{"slug":"AA-"}, {"days":32}, {"start_hour":20,"end_hour":15},
                    {"content":"x"*80001}, {"format":"js"}, {"projects":[{"id":1,"alias":"a","mode":"titles"}]*2}]:
        assert owner(settings,body={**draft,**invalid},code=None).status_code in (400,422)
    print("ok • .81 default state, anonymous denial and validation before writing")

    pid=owner("/projects",body={"title":"SECRET PROJECT"},code=201).json()["id"]
    project=f"/projects/{pid}"
    tomorrow=(datetime.now(zone)+timedelta(days=1)).replace(hour=0,minute=0,second=0,microsecond=0)
    def stamp(hour):
        return (tomorrow+timedelta(hours=hour)).isoformat()
    def task(**fields):
        return owner(project+"/tasks",body={"title":"SECRET TASK","description":"SECRET NOTES",**fields},code=201).json()["id"]
    first=task(start_date=stamp(10),end_date=stamp(12))
    alias=task(start_date=stamp(11),end_date=stamp(13))
    hidden=task(start_date=stamp(15),end_date=stamp(18))
    task(done=True,start_date=stamp(19),end_date=stamp(20))
    task(due_date=stamp(14))
    task(all_day=True,all_day_start=stamp(24)[:10],all_day_end=stamp(48)[:10])
    rule={"id":pid,"alias":"公开名","mode":"busy"}
    draft.update(projects=[rule],tasks=[{"id":hidden,"alias":"","hidden":True},{"id":alias,"alias":"培训","hidden":False}])
    for route in [preview,publish]:
        reader(route,body=draft,code=400)
    a=projection(old(preview,body=draft))
    b=projection(owner(preview,body=draft))
    assert a==b
    assert len(b["sources"])==5 and len(b["page"]["events"])==4
    old(publish,body=draft)
    snapshot=root/".tcymc-public/pages.json"
    copy_snapshot(go,snapshot,uid)
    assert identity["normalized"](old(settings))==identity["normalized"](owner(settings))
    page=anonymous(public)
    assert "no-store" in page.headers["Cache-Control"]
    assert projection(client(go,None)(public))==projection(page)
    for hidden_field in ('"id"','"sources"','"project_id"','"description"','SECRET'):
        assert hidden_field not in page.text
    data=projection(page)
    assert [t["title"] for t in data["events"]]==["Busy","培训","Busy","Busy"]
    assert [e["kind"] for e in data["events"]]==["busy","busy","deadline","busy"]
    assert data["events"][-1]["all_day"]
    assert [i["start"].astimezone(zone).hour for i in data["free"][:2]]==[9,13]
    assert [i["end"].astimezone(zone).hour for i in data["free"][:2]]==[10,21]
    assert "忙碌" in anonymous(public,**{"Accept-Language":"zh-CN"}).text
    print("ok • .81 → Rust actual snapshot, projected events and free intervals, private sources withheld")

    visible={**draft,"projects":[{**rule,"mode":"titles"}],"format":"html",
             "custom_layout":True,"content":"<b>{{availability}}</b>"}
    owner(settings,body=visible)
    assert "SECRET" not in anonymous(public).text
    owner(publish,body=visible)
    assert "SECRET TASK" in anonymous(public).text and "SECRET NOTES" not in anonymous(public).text
    assert reader(settings).json()["published"] is None
    reader(publish,body={**draft,"projects":[]},code=400)
    assert snapshot.stat().st_mode & 0o777==0o600
    copy_snapshot(go,snapshot,uid,back=True)
    assert identity["normalized"](old(settings))==identity["normalized"](owner(settings))
    assert projection(client(go,None)(public))==projection(anonymous(public))
    # Chrono can pad a fraction to nine digits. .81 reads time.Time and
    # emits only significant digits, including in the anonymous projection.
    original=snapshot.read_text()
    for zone_suffix in ["Z","+05:45"]:
        when="2026-03-19T13:40:00.123456780"+zone_suffix
        fixed,n=re.subn(r'("published_at":\s*")[^"]+"',r'\g<1>'+when+'"',original)
        assert n==1
        snapshot.write_text(fixed)
        copy_snapshot(go,snapshot,uid,back=True)
        a,b=identity["normalized"](old(settings)),identity["normalized"](owner(settings))
        assert a==b and a["published_at"]==when.replace("780","78")
        assert projection(client(go,None)(public))==projection(anonymous(public))
    print("ok • .81 fractional publication precision, UTC and non-hour local offset")
    owner(f"/tasks/{first}",method="PATCH",body=[{"op":"replace","path":"/title","value":"新标题"}])
    assert "新标题" in anonymous(public).text
    owner(unpublish,body={})
    anonymous(public,code=404)
    assert owner(settings).json()["draft"]==visible
    print("ok • Rust → .81 storage, publication separate from draft, immediate updates and unpublish")

    pid2=reader("/projects",body={"title":"other"},code=201).json()["id"]
    reader(f"/projects/{pid2}/users",body={"permission":0,"username":login["username"]},code=201)
    owner(publish,body={**draft,"projects":[{**rule,"id":pid2}]})
    anonymous(public)
    reader(f"/projects/{pid2}/users/"+login["username"],method="DELETE",code=204)
    anonymous(public,code=503)
    owner(publish,body=draft)
    sql(f"UPDATE users SET status=2 WHERE id={int(uid)}")
    try:
        anonymous(public,code=503)
    finally:
        sql(f"UPDATE users SET status=0 WHERE id={int(uid)}")
    anonymous(public)
    print("ok • sharing revocation and disabled owner immediately withhold all public results")

    owner(unpublish,body={})
    race={**draft,"slug":"test-race","projects":[]}
    reader(settings,body={**race,"slug":"other-draft"})
    lock_path=snapshot.parent/".pages.lock"
    with ThreadPoolExecutor(max_workers=2) as pool:
        with lock_path.open("r+b") as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            futures=[pool.submit(c,publish,body=race,code=None) for c in (owner,reader)]
            time.sleep(.15)
            assert not any(f.done() for f in futures)
        assert sorted(f.result().status_code for f in futures)==[200,400]
    assert len(json.loads(snapshot.read_bytes()))==2
    assert anonymous("/public/test-race").json()["projects"]==[]
    print("ok • .81 lock inode respected, concurrent duplicate slug rejected without losing another owner's draft")


if __name__=="__main__":
    with identity["servers"]() as (go, server):
        accounts=[drive["acl"]["register"](server) for _ in range(2)]
        with drive["local_server"](accounts[1][0]) as (rust,root):
            checks(go,rust,root,accounts)
