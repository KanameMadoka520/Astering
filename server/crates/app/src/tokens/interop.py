"""API key grants and link renewal. Use exclusively with tools/rewrite/lab run."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import hashlib
import runpy
import secrets

drive = runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity, sql, client = drive["identity"], drive["sql"], drive["client"]
future=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()


def issue(owner, grants, code=201, **kwargs):
    body={"title":"QA credential", "permissions":grants, "expires_at":future, **kwargs}
    return owner("/tokens",body=body,code=code).json()


def checks(go,base,accounts):
    (uid,_,token,_),(other,login,second,_) = accounts
    owner,old,reader = client(base,token),client(go,token),client(base,second)
    pid=owner("/projects",body={"title":"Project"},code=201).json()["id"]
    foreign=reader("/projects",body={"title":"Private"},code=201).json()["id"]
    project=f"/projects/{pid}"
    tid=owner(project+"/tasks",body={"title":"Task"},code=201).json()["id"]
    task=f"/tasks/{tid}"
    other_project=f"/projects/{foreign}"
    old_routes=old("/routes").json()
    routes=owner("/routes").json()
    for group,entries in routes.items():
        assert set(entries)<=set(old_routes[group])
        if group=="caldav":
            assert entries==old_routes[group]
        else:
            for action, metadata in entries.items():
                if (group, action) == ("projects", "projectusers"):
                    # This grant is exclusively for the legacy project-user endpoint.
                    assert metadata == {"method":"GET", "path":"/api/v1/projects/:project/projectusers"}
                else:
                    assert metadata["path"].startswith("/api/v2/")
    assert "tokens" not in routes and "admin" not in routes
    assert routes["tasks"]["read_all"]["method"]=="GET"
    client(base,None)("/routes",code=401)
    issue(owner,{},422)
    assert issue(owner,{"private":["issue"]},400)["code"]==14002
    assert issue(owner,{"tasks":["read_one"]},404,owner_id=other)["code"]==1005
    reader(f"/tokens?owner_id={uid}",code=404)
    printed=issue(owner,{"tasks":["read_one"]})
    read_id=int(printed["id"])
    assert printed["owner_id"]==uid and printed["token"].startswith("tk_") and len(printed["token"])==43
    assert sql(f"SELECT token_sha256 FROM api_tokens WHERE id={read_id}")==hashlib.sha256(printed["token"].encode()).hexdigest()
    assert sql(f"SELECT token_hash IS NULL AND token_salt IS NULL AND token_last_eight IS NULL FROM api_tokens WHERE id={read_id}")=="t"
    def listed(caller):
        # Go RFC3339Nano omits trailing zeros while Chrono uses 3/6/9 digits.
        result=identity["normalized"](caller("/tokens"))
        for item in result["items"]:
            item["expires_at"]=datetime.fromisoformat(item["expires_at"].replace("Z","+00:00"))
        return result
    assert listed(owner)==listed(old)
    assert owner("/tokens?q=CrEdEntiAL&per_page=1").json()["total"]==1
    assert "token" not in owner("/tokens").json()["items"][0]
    reader(f"/tokens/{read_id}",method="DELETE",code=403)
    print("ok • active human management, one-time secret, no scope escalation, .81 list and ownership")

    readonly = client(base,printed["token"])
    for caller in [readonly,client(go,printed["token"])]:
        caller("/token/test")
        assert caller(task).json()["title"]=="Task"
        caller("/tasks",code=401)
        caller(project+"/tasks",code=401)
    for path in ["/routes","/user","/user/sessions","/user/settings/general","/notes","/tokens",
                 "/drive/files",project,project+"/shares",task+"/comments",task+"/attachments"]:
        readonly(path,code=401)
    patch=[{"op":"replace","path":"/title","value":"Changed"}]
    readonly(task,method="PATCH",body=patch,code=401)
    readonly(task,method="HEAD",code=401)
    readonly(task+"?expand=comment_count",code=401)
    readonly(task+"?expand=buckets&expand=subtasks,comments",code=401)
    readonly(task+"?expand=reactions",code=401)
    readonly(task+"?expand=time_entries_count",code=401)
    readonly(task+"?expand=buckets")
    readonly(f"/tokens/{read_id}",method="DELETE",code=401)
    readonly("/user/token",method="POST",code=401)
    print("ok • Rust → .81 token, exact paths, verbs, duplicate/comma expansions and no private sessions")

    old_token=issue(old,{"tasks":["read_all","calendar","create","update"],"other":["routes"],
                         "projects":["read_one"],"tasks_comments":["read_all","create"],
                         "tasks_assignees":["create","read_all"]})
    writer=client(base,old_token["token"])
    assert writer("/routes").json()==routes
    writer("/tasks")
    writer(project+"/tasks")
    writer(task,code=401)
    writer(other_project,code=403)
    writer(other_project+"/tasks",body={"title":"forbidden"},code=403)
    assert writer(task,method="PATCH",body=patch).json()["title"]=="Changed"
    writer(project+"/tasks",body={"title":"Another"},code=201)
    writer(task+"/assignees",body={"user_id":uid},code=201)
    assert writer(task+"/assignees").json()["items"][0]["id"]==uid
    writer(task+f"/assignees/{uid}",method="DELETE",code=401)
    comment=writer(task+"/comments",body={"comment":"A comment"},code=201).json()
    cid=comment["id"]
    owner(f"/comments/{cid}/reactions",body={"value":"👍"},code=201)
    writer(task+"/comments/"+str(cid),code=401)
    assert writer(task+"/comments").json()["items"][0]["reactions"] is None
    data=writer(project+"/tasks?expand=comment_count,comments").json()["items"]
    with_comment=next(t for t in data if t["id"]==tid)
    assert with_comment["comment_count"]==1 and with_comment["comments"][0]["reactions"] is None
    writer("/tasks/calendar?from=2026-01-01&to=2026-01-02")
    full=issue(owner,{"tasks":["read_one"],"tasks_comments":["read_all"],"reactions":["read_all"]})
    expand=client(base,full["token"])
    assert expand(task+"?expand=comments").json()["comments"][0]["reactions"]
    assert expand(f"/comments/{cid}/reactions").json()
    expand(f"/comments/{cid}/reactions",body={"value":"👍"},code=401)
    print("ok • .81 → Rust token, task ACL, assignment, update-only, calendar and nested reaction scopes")

    bot=old("/user/bots",body={"username":"bot-"+secrets.token_hex(7),"name":"QA","status":0},code=201).json()
    bot_id=int(bot["id"])
    bot_key=issue(owner,{"projects":["read_one"]},owner_id=bot_id)
    bot_actor=client(base,bot_key["token"])
    bot_actor(project,code=403)
    owner(project+"/users",body={"permission":0,"username":bot["username"]},code=201)
    bot_actor(project)
    assert owner(f"/tokens?owner_id={bot_id}").json()["items"][0]["id"]==bot_key["id"]
    reader(f"/tokens?owner_id={bot_id}",code=404)
    reader(f"/tokens/{bot_key['id']}",method="DELETE",code=403)
    for target in (uid,bot_id):
        sql(f"UPDATE users SET status=2 WHERE id={int(target)}")
        try:
            bot_actor(project,code=401)
        finally:
            sql(f"UPDATE users SET status=0 WHERE id={int(target)}")
    owner(f"/tokens/{bot_key['id']}",method="DELETE",code=204)
    bot_actor(project,code=401)
    print("ok • owned .81 bot listing and issuance, explicit project rights, disabled parent or bot denied")

    # A generated pre-SHA fixture, not an imported credential.
    raw="tk_"+secrets.token_hex(20)
    salt=secrets.token_hex(16)
    digest=hashlib.pbkdf2_hmac("sha256",raw.encode(),salt.encode(),10000,dklen=50).hex()
    legacy=sql(f"""INSERT INTO api_tokens(owner_id,title,permissions,created,expires_at,token_last_eight,token_hash,token_salt)
        VALUES({int(uid)},'legacy','{{"tasks":["read_one"]}}',now(),now()+interval '1 day',
        '{raw[-8:]}','{digest}','{salt}') RETURNING id""")
    compatibility=client(base,raw)
    compatibility(task)
    assert sql(f"SELECT token_sha256 FROM api_tokens WHERE id={int(legacy)}")==hashlib.sha256(raw.encode()).hexdigest()
    old(f"/tokens/{legacy}",method="DELETE",code=204)
    compatibility(task,code=401)
    expired=issue(owner,{"tasks":["read_one"]},expires_at="2020-01-01T00:00:00Z")
    client(base,expired["token"])(task,code=401)
    owner(f"/tokens/{read_id}",method="DELETE",code=204)
    assert owner(f"/tokens/{read_id}",method="DELETE",code=404).json()["code"]==14017
    for caller in [readonly,client(go,printed["token"])]:
        caller(task,code=401)
    print("ok • generated legacy PBKDF2 credential, .81-compatible lazy migration, expiry and immediate revocation")

    share=owner(project+"/shares",body={"name":"Test","permission":1},code=201).json()
    link=client(base,None)("/shares/"+share["hash"]+"/auth",body={},code=None)
    assert link.status_code==200
    user=client(base,link.json()["token"])
    user("/tokens",code=401)
    user("/routes",code=403)
    owner("/user/token",method="POST",code=400)
    sql(f"UPDATE link_shares SET permission=0 WHERE id={int(share['id'])}")
    renewed=user("/user/token",method="POST")
    assert renewed.json()["$schema"].endswith("/RenewTokenBodyBody.json") and "Set-Cookie" not in renewed.headers
    for server in (go,base):
        visitor=client(server,renewed.json()["token"])
        assert visitor(project).json()["max_permission"]==0
    owner(project+f"/shares/{share['id']}",method="DELETE",code=204)
    user("/user/token",method="POST",code=400)
    print("ok • link-only renewal, .81 reads the downgraded grant, deleted shares cannot renew")


if __name__=="__main__":
    with identity["servers"]() as (go,server):
        accounts=[drive["acl"]["register"](server) for _ in range(2)]
        # Compare the same set of modules. read_matrix and time_contract
        # check the eight additional native scopes with tracking enabled.
        with drive["local_server"](accounts[1][0], modules="none") as (rust,_):
            checks(go,rust,accounts)
