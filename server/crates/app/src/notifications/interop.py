"""Private inbox, feed and subscriptions. Requires an isolated .81 identity DB."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from pathlib import Path
import base64
import runpy
import xml.etree.ElementTree as ET

drive=runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity, sql, client = drive["identity"],drive["sql"],drive["client"]
inbox="/notifications"
atom="/notifications.atom"


def basic(username,secret):
    return {"Authorization":"Basic "+base64.b64encode((username+":"+secret).encode()).decode()}


def titles(call,credentials):
    response=call(atom,**credentials)
    assert response.headers["Content-Type"].startswith("application/atom+xml")
    ns="{http://www.w3.org/2005/Atom}"
    tree=ET.fromstring(response.content)
    return [(e.findtext(ns+"id"),e.findtext(ns+"title")) for e in tree.findall(ns+"entry")]


def checks(go,base,accounts):
    (uid,login,token,_),(other,second_login,second,_) = accounts
    owner,old,reader = client(base,token),client(go,token),client(base,second)
    project=owner("/projects",body={"title":"Parent"},code=201).json()["id"]
    child=owner("/projects",body={"title":"Child","parent_project_id":project},code=201).json()["id"]
    parent,sub=f"/projects/{project}",f"/projects/{child}"
    add,skip=f"/subscriptions/project/{project}",f"/subscriptions/project/{child}"
    reader(add,method="POST",code=403)
    owner("/subscriptions/project/999999999",method="POST",code=404)
    owner("/subscriptions/task/999999999",method="POST",code=404)
    owner("/subscriptions/none/9",method="DELETE",code=422)
    with ThreadPoolExecutor(max_workers=2) as pool:
        codes=list(pool.map(lambda _:owner(add,method="POST",code=None).status_code,range(2)))
    assert sorted(codes)==[201,412]
    assert owner(skip,method="POST",code=412).json()["code"]==12002
    assert old(sub).json()["subscription"]["entity_id"]==project
    assert owner(sub).json()["subscription"]["id"]==old(parent).json()["subscription"]["id"]
    tid=owner(sub+"/tasks",body={"title":"Follow"},code=201).json()["id"]
    task=f"/tasks/{tid}"
    follow=f"/subscriptions/task/{tid}"
    for origin in owner,old:
        assert origin(task).json()["subscription"]["entity_id"]==project
    assert owner(follow,method="POST",code=412).json()["code"]==12002
    owner(skip,method="DELETE",code=204)
    for origin in owner,old:
        assert origin(task).json().get("subscription") is None
        assert origin(sub).json().get("subscription") is None
        assert origin(parent).json()["subscription"]["entity_id"]==project
    owner(skip,method="DELETE",code=403)
    direct=old(skip,method="POST",code=201).json()
    assert owner(task).json()["subscription"]["id"]==direct["id"]
    assert next(t for t in owner("/projects").json()["items"] if t["id"]==child)["subscription"]["id"]==direct["id"]
    owner(follow,method="DELETE",code=204)
    assert old(task).json().get("subscription") is None
    own=owner(follow,method="POST",code=201).json()
    assert own["$schema"].endswith("Subscription.json") and own["entity"]=="task" and own["entity_id"]==tid
    assert old(task).json()["subscription"]["id"]==own["id"]
    print("ok • inherited project follows, direct task opt-out, concurrent duplicate, .81 bidirectional projections")

    owner(parent+"/users",body={"permission":0,"username":second_login["username"]},code=201)
    reader(add,method="POST",code=201)
    reader(follow,method="DELETE",code=204)
    owner(task+"/assignees",body={"user_id":other},code=201)
    assert reader(task).json().get("subscription") is None
    reader(add,method="DELETE",code=204)
    t2=owner(sub+"/tasks",body={"title":"Assigned"},code=201).json()["id"]
    owner(f"/tasks/{t2}/assignees",body={"user_id":other},code=201)
    assert reader(f"/tasks/{t2}").json()["subscription"]["entity_id"]==t2
    share=owner(parent+"/shares",body={"name":"Visitor","permission":0},code=201).json()
    visitor=client(base,None)("/shares/"+share["hash"]+"/auth",body={}).json()
    guest=client(base,visitor["token"])
    guest(add,method="POST",code=403)
    guest(inbox,code=403)
    guest(parent)
    assert guest(parent).json().get("subscription") is None
    print("ok • assignment preserves a mute and creates a missing follow, no link identity leakage")

    sql(f"""DELETE FROM notifications WHERE notifiable_id IN ({uid},{other});
        UPDATE users SET name='Updated' WHERE id={uid};
        INSERT INTO notifications(name,project_id,notifiable_id,notification,created) VALUES
        ('task.created',{child},{other},'{{"task":{{"id":{tid},"title":"Task & <test>","index":12}},"doer":{{"id":{uid},"username":"stale"}}}}',now()),
        ('api_token.expiring.week',0,{other},'{{"api_token":{{"title":"Expires","token":"secret"}}}}',now()),
        ('account',0,{other},'{{"item":2}}',now()),
        ('unknown',-1,{other},'{{"hidden":"yes"}}',now()),
        ('other',0,{uid},'{{"other":true}}',now());""")
    mine=owner(inbox).json()["items"][0]["id"]
    counter="X-Astering-Unread"
    head=reader(inbox)
    assert head.headers[counter]=="3" and counter.lower() in head.headers["Access-Control-Expose-Headers"].lower()
    assert reader(inbox+"?page=2&per_page=2").headers[counter]=="3"
    data=head.json()
    assert data["total"]==3 and data["$schema"].endswith("PaginatedDatabaseNotification.json")
    assert [n["name"] for n in data["items"]]==["account","api_token.expiring.week","task.created"]
    assert "secret" not in repr(data) and "hidden" not in repr(data)
    detail=data["items"][-1]
    nid=detail["id"]
    assert detail["notification"]["doer"]["name"]=="Updated"
    assert reader(inbox+"?page=2&per_page=2").json()["items"]==[detail]
    reader(inbox+f"/{mine}",method="PUT",body={"read":True},code=403)
    marked=reader(inbox+f"/{nid}",method="PUT",body={"read":True,"id":mine}).json()
    assert marked["read"] and marked["id"]==nid
    assert reader(inbox).headers[counter]=="2"
    assert not client(go,second)(inbox).json()["items"][-1]["read_at"].startswith("0001")
    reader(inbox+f"/{nid}",method="PUT",body={"read":False})
    assert client(go,second)(inbox).json()["items"][-1]["read_at"].startswith("0001")
    print("ok • authorized paging, user refresh, token redaction, single-event read/unread and .81 state")

    def issue(actor,scope,owner_id=0):
        return actor("/tokens",body={"title":"test","permissions":scope,"owner_id":owner_id,
            "expires_at":(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()},code=201).json()
    key=issue(client(go,second),{"feeds":["access"]})
    creds=basic(second_login["username"],key["token"])
    anonymous=client(base,None)
    expected=titles(client(go,None),creds)
    assert len(expected)==2 and "Task & <test>" in expected[-1][1]
    assert titles(anonymous,creds)==expected
    assert sql(f"SELECT count(*) FROM notifications WHERE notifiable_id={other} AND read_at IS NOT NULL AND read_at>timestamp '0001-01-01'")=="0"
    for headers in [{},basic(login["username"],key["token"]),basic(second_login["username"],second_login["password"]),
                    basic(second_login["username"],"tk_"),{"Authorization":"Basic Invalid"}]:
        assert anonymous(atom,code=401,**headers).headers["WWW-Authenticate"].startswith("Basic")
    client(base,key["token"])(inbox,code=401)
    client(base,key["token"])(atom,code=401)
    inbox_key=issue(reader,{"notifications":["read_all"]})
    scoped=client(base,inbox_key["token"])
    assert scoped(inbox).json()["total"]==3
    scoped(inbox,method="POST",code=401)
    scoped(inbox,method="DELETE",code=401)
    scoped(inbox+f"/{nid}",method="PUT",body={"read":True},code=401)
    anonymous(atom,code=401,**basic(second_login["username"],inbox_key["token"]))
    # At most the latest 50 rows, without turning a read into an event.
    sql(f"""INSERT INTO notifications(name,project_id,notifiable_id,notification,created)
        SELECT 'task.created',{child},{other},'{{"task":{{"id":{tid},"title":"Event","index":12}}}}',now()
        FROM generate_series(1,52)""")
    limited=titles(anonymous,creds)
    assert len(limited)==50 and limited==titles(client(go,None),creds)
    assert scoped(inbox+"?per_page=2").headers[counter]=="55"
    print("ok • 50-entry Atom contract, .81 stable IDs and XML titles, username-bound Basic, no implicit reads")

    owner(parent+"/users/"+second_login["username"],method="DELETE",code=204)
    assert scoped(inbox).headers[counter]=="2"
    data=scoped(inbox).json()
    assert data["total"]==2 and all(r["id"]!=nid for r in data["items"])
    assert len(titles(anonymous,creds))==1
    reader(inbox+f"/{nid}",method="PUT",body={"read":True},code=403)
    reader(f"/subscriptions/task/{t2}",method="DELETE",code=403)
    # Final access revocation already pruned the subscription. Simulate an
    # older persisted stale row to verify the owner's cleanup-only path.
    sql(f"INSERT INTO subscriptions(user_id,entity_type,entity_id,created) VALUES({other},3,{t2},now())")
    reader(f"/subscriptions/task/{t2}",method="DELETE",code=204)
    reader(f"/subscriptions/task/{t2}",method="POST",code=403)
    reader(f"/tokens/{key['id']}",method="DELETE",code=204)
    anonymous(atom,code=401,**creds)
    bulk=client(base,issue(reader,{"notifications":["delete","mark_all_as_read"]})["token"])
    bulk(inbox,code=401)
    response=bulk(inbox,method="POST").json()
    assert response["message"]=="success" and response["$schema"].endswith("MarkAllReadBodyBody.json")
    assert all(not e["read_at"].startswith("0001") for e in reader(inbox).json()["items"])
    assert reader(inbox).headers[counter]=="0"
    bulk(inbox,method="DELETE",code=204)
    assert reader(inbox).json()["total"]==0 and owner(inbox).json()["total"]==1
    assert sql(f"SELECT count(*) FROM notifications WHERE notifiable_id={other}")=="0"
    print("ok • revocation covers list, Atom and mark; only one's own row may be removed; bulk scoped to one owner")


if __name__=="__main__":
    with identity["servers"]() as (go,server):
        checks(go,server,[drive["acl"]["register"](server) for _ in range(2)])
