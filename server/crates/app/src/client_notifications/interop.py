"""Android notification snapshot interoperability. Only tools/rewrite/lab identity."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
import runpy
import uuid

drive = runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity, sql, client = drive["identity"], drive["sql"], drive["client"]
grant = "/user/client/notifications/token"
snapshot = "/client/notifications/snapshot"


def when(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def install(call, data, uid):
    response = call(grant, body=data, code=201)
    assert "no-store" in response.headers["Cache-Control"] and "Set-Cookie" not in response.headers
    item = response.json()
    assert item["scope"] == "client:notifications_snapshot" and item["user_id"] == uid
    assert item["$schema"].endswith("ClientNotificationGrantBody.json")
    assert when(item["expires_at"]) - when(item["server_time"]) == timedelta(days=30)
    return item


def stripped(call):
    response = call(snapshot)
    assert "no-store" in response.headers["Cache-Control"]
    row = response.json()
    assert row.pop("$schema").endswith("ClientNotificationSnapshot.json")
    now = when(row.pop("generated_at"))
    assert when(row.pop("horizon_end")) - now == timedelta(days=7)
    assert when(row.pop("valid_until")) - now == timedelta(days=1)
    for name in ("tasks", "reminders", "notifications"):
        for record in row[name]:
            for field, value in record.items():
                if field.endswith("_at") and value:
                    record[field] = when(value)
    return row


def checks(go,base,accounts):
    (uid,login,token,_),(other,_,second,_) = accounts
    owner,old,reader = client(base,token),client(go,token),client(base,second)
    d = {"installation_id":str(uuid.uuid4()), "device_name":"测试手机"}
    for bad in [{"installation_id":str(uuid.UUID(int=0))}, {"device_name":" abc"}, {"device_name":"a\nb"}]:
        assert owner(grant, body=d|bad, code=400).json()["code"] == 20005
    mobile = install(old,d,uid)
    same_id = install(reader,d,other)
    caller = client(base,mobile["token"])
    assert stripped(caller) == stripped(old)
    for path in ["/token/test","/tokens","/user","/notes","/drive/files","/tasks","/projects"]:
        caller(path,code=401)
    caller(grant,body=d,code=401)
    mobile = install(owner,d,uid)
    caller(snapshot,code=401)
    assert stripped(client(base,same_id["token"]))["user_id"] == other
    caller,legacy = client(base,mobile["token"]),client(go,mobile["token"])
    assert stripped(caller) == stripped(legacy)
    print("ok • both directions .81 grants, scope, invalid labels, installation and account isolation")

    personal=owner("/projects",body={"title":"Mine"},code=201).json()["id"]
    share=owner(f"/projects/{personal}/shares",body={"name":"Test","permission":0},code=201).json()
    visitor=client(base,None)("/shares/"+share["hash"]+"/auth",body={}).json()
    client(base,visitor["token"])(snapshot,code=403)
    bot=old("/user/bots",body={"username":"bot-"+uuid.uuid4().hex[:12],"status":0},code=201).json()
    bot_key=owner("/tokens",body={"title":"QA","permissions":{"client":["notifications_snapshot"]},
        "owner_id":bot["id"],"expires_at":(datetime.now(timezone.utc)+timedelta(days=1)).isoformat()},code=201).json()
    client(base,bot_key["token"])(snapshot,code=403)
    sql(f"UPDATE users SET status=2 WHERE id={uid}")
    try:
        caller(snapshot,code=401)
    finally:
        sql(f"UPDATE users SET status=0 WHERE id={uid}")
    print("ok • visitor, bot and disabled owner cannot use background snapshot")
    outsider=reader("/projects",body={"title":"Private"},code=201).json()["id"]
    pid=reader("/projects",body={"title":"Shared"},code=201).json()["id"]
    share=f"/projects/{pid}/users"
    reader(share,body={"permission":0,"username":login["username"]},code=201)
    def task(project,who,title,days=1):
        return int(sql(f"""INSERT INTO tasks(index,project_id,created_by_id,title,due_date,created,updated)
            SELECT 1+coalesce(max(index),0),{project},{who},'{title}',now()+interval '{days} days',now(),now() FROM tasks WHERE project_id={project} RETURNING id"""))
    mine=task(personal,uid,"测"*134)
    routine=task(personal,uid,"Routine",10)
    event=task(personal,uid,"All day",10)
    past=task(personal,uid,"Past",-1)
    outsider_task=task(outsider,uid,"Forbidden")
    muted=task(pid,other,"Muted")
    other_task=task(pid,other,"Other")
    assigned=task(pid,other,"Assigned")
    sql(f"""UPDATE users SET timezone='Asia/Shanghai' WHERE id={uid};
        UPDATE tasks SET start_date=now()+interval '10 minutes' WHERE id={mine};
        UPDATE tasks SET all_day=true,all_day_start=(current_date-2)::text,
            all_day_end=(current_date+2)::text WHERE id={event};
        INSERT INTO task_assignees(task_id,user_id,created) VALUES({assigned},{uid},now());
        INSERT INTO task_reminders(task_id,reminder,created) VALUES({assigned},now()+interval '2 hours',now());
        INSERT INTO task_routines(task_id,enabled,timezone,created,updated)
            VALUES({routine},true,'UTC',now(),now());
        INSERT INTO task_reminders(task_id,reminder,relative_to,relative_period,created)
            VALUES({routine},timestamp '0001-01-01','routine_period_end',0,now());
        INSERT INTO subscriptions(entity_type,entity_id,muted,user_id,created)
            VALUES(2,{pid},false,{uid},now()),(3,{muted},true,{uid},now());
        DELETE FROM notifications WHERE notifiable_id={uid};
        INSERT INTO notifications(name,project_id,notifiable_id,created,notification) VALUES
            ('task.reminder',{personal},{uid},now(),'{{"reminder_key":"reminder:123","reminder_trigger_at":"2026-03-01T04:05:06Z","body":"never return"}}'),
            ('task.reminder',{personal},{uid},now(),'{{"reminder_key":"reminder:0123","reminder_trigger_at":"2026-03-01T04:05:06Z"}}'),
            ('task.comment',{pid},{uid},now(),'{{"comment":"never return"}}'),
            ('personal.event',0,{uid},now(),'{{}}');
        INSERT INTO notifications(name,project_id,notifiable_id,created,notification,read_at)
            VALUES('task.read',{personal},{uid},now(),'{{}}',now())""")
    newest=int(sql(f"SELECT max(id) FROM notifications WHERE notifiable_id={uid}"))
    sql(f"""INSERT INTO notifications(name,project_id,notifiable_id,created,notification)
        VALUES('invisible',{outsider},{uid},now(),'{{}}'),('other',{pid},{other},now(),'{{}}')""")
    data=stripped(caller)
    assert stripped(legacy)==data==stripped(owner)
    assert data["timezone"]=="Asia/Shanghai" and data["newest_notification_id"]==newest
    assert data["counts"]==dict(personal_open=6,overdue=1,due_in_window=3,upcoming=2,unread_notifications=4)
    assert [t["id"] for t in data["tasks"]]==[mine,event,past,other_task,assigned]
    assert data["tasks"][0]["title"]=="测"*100 and outsider_task not in [t["id"] for t in data["tasks"]]
    assert sorted((r["source"],r["task_id"]) for r in data["reminders"])==sorted([
        ("start",mine),("due",mine),("explicit",routine),("due",other_task),("explicit",assigned)])
    assert [n.get("reminder_key") for n in data["notifications"]]==[None,None,None,"reminder:123"]
    assert "never return" not in repr(data)
    print("ok • .81 exact visible deadlines, all-day, titles, assigned and subscribed tasks, muted overrides, metadata")

    path=f"/tasks/{routine}/routine"
    cfg=owner(path).json()
    owner(path+"/check-in",body={"date":cfg["date"],"revision":cfg["revision"],"completed":True})
    reader(share+f"/{login['username']}",method="DELETE",code=204)
    data=stripped(caller)
    assert data==stripped(legacy)
    assert data["counts"]["personal_open"]==4 and data["counts"]["unread_notifications"]==3
    assert all(r["task_id"]==mine for r in data["reminders"])
    assert int(sql(f"SELECT count(*) FROM notifications WHERE notifiable_id={uid} AND read_at IS NULL")) >= 5
    print("ok • completed routine omitted, project revoked, unmodified read states")

    sql(f"""INSERT INTO tasks(index,project_id,created_by_id,title,due_date,created,updated)
        SELECT 1000+n,{personal},{uid},'many',now()+interval '4 days',now(),now() FROM generate_series(1,530)n;
        INSERT INTO notifications(name,notifiable_id,created,notification)
        SELECT 'test',{uid},now(),'{{}}' FROM generate_series(1,62)""")
    data=stripped(caller)
    assert data==stripped(legacy)
    for name,limit in [("tasks",200),("notifications",50),("reminders",512)]:
        assert len(data[name])==limit and data[name+"_complete"] is False
    assert data["counts"]["personal_open"]==534 and data["counts"]["unread_notifications"]==65
    print("ok • independent limits 200/512/50, counts not truncated")

    sql(f"UPDATE api_tokens SET expires_at=now()+interval '10 minutes' WHERE id={int(mobile['token_id'])}")
    short=caller(snapshot).json()
    assert timedelta(minutes=9)<when(short["valid_until"])-when(short["generated_at"])<=timedelta(minutes=10)
    marker="Astering Android notifications ["+d["installation_id"]+"] another app"
    general=owner("/tokens",body={"title":marker,"permissions":{"projects":["read_one"]},
        "expires_at":(datetime.now(timezone.utc)+timedelta(days=1)).isoformat()},code=201).json()
    with ThreadPoolExecutor(max_workers=3) as pool:
        issued=list(pool.map(lambda _:install(owner,d,uid),range(3)))
    caller(snapshot,code=401)
    assert sum(client(base,row["token"])(snapshot,code=None).status_code==200 for row in issued)==1
    assert client(base,general["token"])(f"/projects/{personal}").json()["id"]==personal
    for _ in range(9):
        install(owner,d|{"installation_id":str(uuid.uuid4())},uid)
    assert owner(grant,body=d|{"installation_id":str(uuid.uuid4())},code=409).json()["code"]==20005
    current=install(owner,d,uid)
    owner(f"/tokens/{current['token_id']}",method="DELETE",code=204)
    client(base,current["token"])(snapshot,code=401)
    client(base,None)(snapshot,code=401)
    print("ok • ten devices, concurrent rotation, no collision with regular key, short expiry and explicit revocation")


if __name__=="__main__":
    with identity["servers"]() as (go,server):
        checks(go,server,[drive["acl"]["register"](server) for _ in range(2)])
