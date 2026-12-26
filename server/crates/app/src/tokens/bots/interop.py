"""Private, synthetic bot identities. Run only through tools/rewrite/lab."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
import runpy
import uuid

drive=runpy.run_path(str(Path(__file__).resolve().parents[2] / "drive/interop.py"))
identity, sql, client = drive["identity"],drive["sql"],drive["client"]
path="/user/bots"


def unique():
    return "bot-"+uuid.uuid4().hex[:16]


def checks(go,base,root,accounts):
    (uid,_,token,_),(other,_,second,_) = accounts
    owner,old,reader = client(base,token),client(go,token),client(base,second)
    client(base,None)(path,code=401)
    for name,status,code in [("",422,0),("foo",400,1034),("bot- spaces",412,1022)]:
        response=owner(path,body={"username":name},code=status)
        if code:
            assert response.json()["code"]==code
    previous=old(path,body={"username":unique()},code=201).json()
    name=unique()
    bot=owner(path,body={"username":name,"id":other,"bot_owner_id":other,"email":"other@example.test",
                         "password":"ignore","is_admin":True,"name":"助手","status":2},code=201).json()
    bid=int(bot["id"])
    single=path+f"/{bid}"
    assert bot["status"]==0 and bot["bot_owner_id"]==uid and bid!=other
    assert "email" not in bot and "password" not in bot
    assert sql(f"SELECT issuer='local' AND password='' AND email='' AND NOT is_admin FROM users WHERE id={bid}")=="t"
    assert owner(path,body={"username":name},code=400).json()["code"]==1001
    assert identity["normalized"](owner(path))==identity["normalized"](old(path))
    assert owner(path+"?page=2&per_page=1").json()["items"][0]["id"]==bid
    assert owner(path+"?q=助手").json()["total"]==1 and reader(path).json()["total"]==0
    assert identity["normalized"](owner(single))==identity["normalized"](old(single))
    assert owner(path+"/"+str(previous["id"])).json()["username"]==previous["username"]
    print("ok • .81 owned bots cross-read, pagination, validations, untrusted ownership and credential fields")

    tag=owner(single).headers["ETag"]
    owner(single,code=304,**{"If-None-Match":tag})
    for target in [single,path+f"/{uid}",path+"/1000000000"]:
        for method in ["GET","DELETE","PUT","PATCH"]:
            req={"status":0} if method in {"PUT","PATCH"} else None
            assert reader(target,method=method,body=req,code=404,**{"If-None-Match":tag}).json()["code"]==1005
    disabled=owner(single,method="PATCH",body=[{"op":"replace","path":"/status","value":2}],**{"If-Match":tag}).json()
    assert disabled["name"]=="助手" and disabled["status"]==2
    assert owner(single,**{"If-None-Match":tag}).headers["ETag"]!=tag
    for method in ["PUT","PATCH","DELETE"]:
        owner(single,method=method,body={"status":0} if method!="DELETE" else None,code=412,**{"If-Match":tag})
    assert old(single).json()["status"]==2
    owner(single,method="PUT",body={"name":"Keep disabled"},code=422)
    owner(single,method="PUT",body={"status":1},code=422)
    owner(single,method="PATCH",body={"bot_owner_id":other},code=422)
    owner(single,method="PATCH",body={"username":"bad"},code=400)
    owner(single,method="PATCH",body={"username":previous["username"]},code=400)
    owner(single,method="PATCH",body=[{"op":"test","path":"/status","value":0},
          {"op":"replace","path":"/name","value":"Not set"}],code=409)
    assert owner(single).json()["name"]=="助手"
    changed=owner(single,method="PATCH",body={"name":"Agent"},**{"Content-Type":"application/merge-patch+json"}).json()
    assert changed["status"]==2 and changed["username"]==name
    renamed=unique()
    body={"id":other,"bot_owner_id":other,"username":renamed,"name":"Updated","status":0}
    assert owner(single,method="PUT",body=body).json()["bot_owner_id"]==uid
    assert old(single).json()["username"]==renamed
    print("ok • owner-only 404 before 304, stale-guarded JSON Patch, merge patch and required PUT status")

    pid=owner("/projects",body={"title":"Project"},code=201).json()["id"]
    project=f"/projects/{pid}"
    tid=owner(project+"/tasks",body={"title":"Keep"},code=201).json()["id"]
    attach=f"/tasks/{tid}/attachments"
    key={"title":"Bot","owner_id":bid,"expires_at":(datetime.now(timezone.utc)+timedelta(days=2)).isoformat(),
        "permissions":{"projects":["read_one"],"tasks_attachments":["create","read_all","delete"]}}
    api=client(base,owner("/tokens",body=key,code=201).json()["token"])
    api(path,code=401)
    api(path,body={"username":unique()},code=401)
    api(project,code=403)
    owner(project+"/users",body={"permission":1,"username":renamed},code=201)
    api(project)
    owner(single,method="PATCH",body={"status":2})
    api(project,code=401)
    owner("/tokens",body=key,code=404)
    owner(single,method="PATCH",body={"status":0})
    api(project)
    print("ok • no inherited owner access, explicit sharing, immediate suspension and reactivation")

    def upload():
        blob=api(attach,files={"files":("asset.png",drive["png"]())},code=201).json()["success"][0]
        return attach+"/"+str(blob["id"]),root/str(blob["file"]["id"])
    a,one=upload()
    b,two=upload()
    assert one.exists() and two.exists()
    api(a,method="DELETE",code=204)
    assert one.exists()
    # Simulate a legacy bot with an owned project. The failed delete must not
    # revoke its token or remove bytes, whatever the route retries do.
    sql(f"UPDATE projects SET owner_id={bid} WHERE id={pid}")
    try:
        owner(single,method="DELETE",code=409)
        assert one.exists() and two.exists()
        api(project)
    finally:
        sql(f"UPDATE projects SET owner_id={uid} WHERE id={pid}")
    team=owner("/teams",body={"name":"Test"},code=201).json()["id"]
    owner(f"/teams/{team}/members",body={"username":renamed},code=201)
    owner(f"/teams/{team}/members/{renamed}/admin",body={})
    sql(f"UPDATE team_members SET admin=false WHERE team_id={team} AND user_id={uid}")
    try:
        owner(single,method="DELETE",code=409)
        api(project)
    finally:
        sql(f"UPDATE team_members SET admin=true WHERE team_id={team} AND user_id={uid}")
    owner(single,method="DELETE",code=204)
    assert sql(f"SELECT count(*) FROM team_members WHERE user_id={bid}")=="0"
    api(project,code=401)
    old(single,code=404)
    owner(single,method="DELETE",code=404)
    assert sql(f"SELECT count(*) FROM users_projects WHERE user_id={bid}")=="0"
    assert sql(f"SELECT count(*) FROM api_tokens WHERE owner_id={bid}")=="0"
    assert not one.exists() and two.read_bytes()==drive["png"]()
    assert owner(b).content==drive["png"]()
    owner(b,method="DELETE",code=204)
    assert not two.exists()
    print("ok • blocked deletion preserves grants and files, commit retires access, shared image survives until last unlink")

    fresh=unique()
    with ThreadPoolExecutor(max_workers=2) as pool:
        codes=list(pool.map(lambda _:owner(path,body={"username":fresh},code=None).status_code, range(2)))
    assert sorted(codes)==[201,400]
    owner(path+"/"+str(previous["id"]),method="DELETE",code=204)
    assert old(path).json()["total"]==1
    print("ok • concurrent duplicate prevention, Rust removal of .81-created bot")


if __name__=="__main__":
    with identity["servers"]() as (go,server):
        accounts=[drive["acl"]["register"](server) for _ in range(2)]
        with drive["local_server"](accounts[1][0]) as (rust,tmp):
            checks(go,rust,tmp,accounts)
