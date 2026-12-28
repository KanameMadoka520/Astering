"""Disabled module parity against the .81 baseline. See management_contract for native operations."""
from pathlib import Path
import runpy
import secrets
import json

root=Path(__file__).resolve().parent
drive=runpy.run_path(str(root.parent/"drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]
issue=runpy.run_path(str(root.parent/"tokens/interop.py"))["issue"]
exchange=runpy.run_path(str(root.parent/"shares/interop.py"))["exchange"]


def checks(go,base,records,signup):
    (uid,login,token,_),(tid,person,second,_)=records
    owner,friend=client(base,token),client(base,second)
    canary=secrets.token_hex(8)
    project=owner("/projects",body={"title":canary,"description":"No permission inheritance"},code=201).json()["id"]
    other=friend("/projects",body={"title":"Not in the panel"},code=201).json()["id"]
    shared=owner(f"/projects/{project}/shares",body={"permission":2},code=201).json()
    link=exchange(base,shared)
    key=issue(owner,{"tasks":["read_one"]})["token"]
    routes=[
        ("GET","/overview"),("GET","/projects"),
        ("PATCH",f"/projects/{project}/owner"),
        ("GET","/users"),("POST","/users"),
        ("DELETE",f"/users/{tid}?mode=now"),("PATCH",f"/users/{tid}/admin"),
        ("PATCH",f"/users/{tid}/password"),
        ("POST",f"/users/{tid}/password-reset-email"),
        ("PATCH",f"/users/{tid}/status"),
    ]
    def assert_denied(visitor,status):
        for method,path in routes:
            # Empty mutation bodies avoid ever invoking an authorized action.
            # Authorization has to happen before validating the request shape.
            result=visitor("/admin"+path,method=method,body={} if method in ("PATCH","POST") else None,code=status)
            for hidden in [login["username"],person["username"],canary,"is_admin","new_password","owner_id"]:
                assert hidden not in result.text
    for target in [go,base]:
        assert_denied(client(target,None),401)
        assert_denied(client(target,second),404)
    print("ok • 10 .81 routes: anonymous 401, human non-admin 404 before payload validation")
    sql(f"UPDATE users SET is_admin=true WHERE id={uid}")
    try:
        # Deployment roles cannot enable disabled services.
        assert_denied(client(go,token),404)
        assert_denied(owner,404)
        with drive["local_server"](uid, modules="none") as (operator,_):
            elevated=client(operator,token)
            assert elevated("/system/accounts/access").json()["can_manage_accounts"]
            assert_denied(elevated,404)
        print("ok • instance role and Astering operator access cannot enable a disabled site module")
        for visitor in [client(base,link),client(base,key)]:
            assert_denied(visitor,401)
        owner("/admin/projects/not-an-integer/owner",method="PATCH",body={},code=404)
        assert owner(f"/projects/{other}",code=None).status_code in (403,404)
        assert friend(f"/projects/{project}",code=None).status_code in (403,404)
        assert owner("/user").json()["id"]==uid and friend("/user").json()["id"]==tid
        print("ok • scoped credential, project-admin link and malformed identifier all denied; personal project ACLs unchanged")
        request={**login,"username":"unprivileged-"+canary,"email":"person-"+canary+"@example.test"}
        for field in ("is_admin","skip_email_confirm"):
            body={**request,field:True}
            owner("/register",body=body,code=404)
            assert client(signup,token)("/register",body=body,code=None).status_code in (400,422)
        assert sql(f"SELECT count(*) FROM users WHERE username='unprivileged-{canary}'")=="0"
        print("ok • public signup rejects role and activation overrides even when sent by a privileged session")

        # Validate ONLY the SQL projection on this isolated synthetic database.
        # Check the minimal field projection even with the site module off.
        def project_read(statement):
            return json.loads(sql(statement))
        stats=project_read((root/"overview.sql").read_text())
        assert stats["users"]>=2 and stats["projects"]>=2 and stats["tasks"]>=0 and stats["shares"]["link_shares"]>=1
        query=(root/"users.sql").read_text()
        user=project_read(f"PREPARE member(bigint,text,bigint,bigint) AS {query}; EXECUTE member({uid},'',1,0)")
        assert user["username"]==login["username"] and user["is_admin"]
        assert set(user)<=set("id username name email issuer subject is_admin auth_provider bot_owner_id created updated status".split())
        catalog=(root/"projects.sql").read_text()+(root/"where.sql").read_text()
        read=f"PREPARE plans(bigint,bool,bigint[],text,bigint,bigint) AS {catalog} ORDER BY p.id DESC LIMIT $5 OFFSET $6;"
        for selector in [f"{uid},true,ARRAY[{project}],''",f"{uid},false,ARRAY[]::bigint[],'{canary}'"]:
            result=project_read(read+f" EXECUTE plans({selector},1,0)")
            assert result["id"]==project and result["owner"]["id"]==uid and "email" not in result["owner"]
        assert not sql(read+f" EXECUTE plans({tid},false,ARRAY[{project}],'',1,0)")
        default=int(sql(f"SELECT default_project_id FROM users WHERE id={uid}"))
        assert not sql(read+f" EXECUTE plans({uid},true,ARRAY[{default}],'',1,0)")
        print("ok • SQL projections tested in isolation, counts and owner filters, no auth secrets or owner email in projects")
        sql(f"UPDATE users SET status=2 WHERE id={uid}")
        assert_denied(owner,401)
        print("ok • disabling the actor invalidates the previously valid session immediately")
    finally:
        sql(f"UPDATE users SET is_admin=false,status=0 WHERE id={uid}")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        accounts=[drive["acl"]["register"](base) for _ in range(2)]
        with drive["local_server"](0, modules="none") as (disabled, _):
            checks(go,disabled,accounts,base)
