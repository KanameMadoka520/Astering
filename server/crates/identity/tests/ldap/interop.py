"""Two synthetic local services and a temporary CA. No production LDAP access."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import tempfile
import time

from directory import directory

src=Path(__file__).resolve().parents[3]/"app"/"src"
test=runpy.run_path(str(src/"system/interop.py"))
local,drive,client,sql,identity=[test[k] for k in ("local","drive","client","sql","identity")]
call,pair=identity["call"],identity["pair"]


def run(go,base,work):
    files,fixture=work/"files",work/"fixture"
    for path in files,fixture:
        path.mkdir()
    owner,personal,owner_token,_=drive["acl"]["register"](base)
    pid=client(base,owner_token)("/projects",body={"title":"LDAP access"},code=201).json()["id"]
    with directory(fixture,drive["png"]()) as (cfg,login):
        with local(files,**cfg) as api:
            auth=client(api,None)("/info").json()["auth"]
            assert auth["ldap"]["enabled"] and auth["local"]["enabled"]
            assert cfg["ASTERING_AUTH_LDAP_BINDPASSWORD"] not in str(auth)
            session,_=pair(call(api,"/v2/login",data=personal))
            assert client(api,session)("/user").json()["id"]==owner
            print("PASS local password fallback and service secret excluded")
            def sign_in(_):
                return pair(call(api,"/v2/login",data=login))[0]
            with ThreadPoolExecutor(max_workers=2) as pool:
                sessions=list(pool.map(sign_in,range(2)))
            token=sessions[0]
            account=client(api,token)("/user").json()
            uid=account["id"]
            assert account["username"]==login["username"] and account["name"]=="Local Test"
            assert client(go,sessions[1])("/user").json()["id"]==uid!=owner
            assert sql(f"SELECT count(*) FROM users WHERE id={uid} AND issuer='ldap' AND subject=username AND NOT is_admin AND password=''")=="1"
            print("PASS concurrent LDAP provision, ordinary account and .81 session")
            membership=f"""SELECT t.id FROM teams t JOIN team_members m ON m.team_id=t.id
                            WHERE m.user_id={uid} AND NOT admin AND t.issuer='ldap'"""
            tid=int(sql(membership))
            sql(f"INSERT INTO team_projects(team_id,project_id,permission,created,updated) VALUES({tid},{pid},1,now(),now())")
            guest=client(api,token)
            guest(f"/projects/{pid}")
            guest(f"/subscriptions/project/{pid}",method="POST",code=201)
            print("PASS membership matching and grant inherited through group")
            photo=f"SELECT avatar_file_id FROM users WHERE id={uid} AND avatar_provider='ldap'"
            for _ in range(50):
                if sql(photo):
                    break
                time.sleep(.06)
            photo_id=int(sql(photo))
            assert photo_id>0
            for path in ["/user/settings/avatar/provider","/user/settings/general"]:
                assert identity["normalized"](guest(path)) == identity["normalized"](client(go,token)(path))
            assert guest("/user/settings/totp",code=412).json()["code"]==1021
            assert guest("/user/settings/totp/enroll",body={"password":personal["password"]},code=412).json()["code"]==1021
            print("PASS directory picture, .81 profile parity and external MFA restrictions")
        cfg.update(
            ASTERING_AUTH_LDAP_ATTRIBUTE_ID="entryUUID",
            ASTERING_AUTH_LDAP_GROUPSYNCFILTER="(&(objectClass=groupOfNames)(member={userdn}))",
            ASTERING_AUTH_LDAP_GROUPSYNCUSESERVICEACCOUNT="true",
            ASTERING_AUTH_LOCAL_ENABLED="false",
        )
        with local(files,**cfg) as api:
            guest=client(api,token)
            auth=guest("/info").json()["auth"]
            assert auth["ldap"]["enabled"] and not auth["local"]["enabled"]
            assert not auth["local"]["registration_enabled"]
            guest("/register",body={},code=404)
            call(api,"/v2/login",data=personal,code=403)
            call(api,"/v2/login",data={**login,"password":personal["password"]},code=403)
            call(api,"/v2/login",data={**login,"username":"*"},code=403)
            print("PASS LDAP-only login excludes local registration and credentials")
            legacy=call(api,"/v1/login",data=login).json()["token"]
            assert client(go,legacy)("/user").json()["id"]==uid
            assert int(sql(membership))==tid
            assert sql(f"SELECT length(subject) FROM users WHERE id={uid}")=="36"
            assert sql(f"SELECT length(external_id) FROM teams WHERE id={tid}")=="36"
            guest(f"/projects/{pid}")
            print("PASS stable subject + group migration, service bind and legacy login")
            sql(f"UPDATE users SET status=2 WHERE id={uid}")
            call(api,"/v2/login",data=login,code=412)
            sql(f"UPDATE users SET status=0 WHERE id={uid}")
            sql(f"INSERT INTO totp(user_id,secret,url,enabled) VALUES({uid},'JBSWY3DPEHPK3PXP','',true)")
            call(api,"/v2/login",data=login,code=412)
            sql(f"DELETE FROM totp WHERE user_id={uid}")
            assert int(sql(photo))==photo_id
            assert sql(f"SELECT count(*) FROM drive_files WHERE owner_id={uid}")=="1"
            print("PASS inactive and TOTP gates, unchanged photo deduplicated")
        cfg.update(ASTERING_AUTH_LDAP_GROUPSYNCFILTER="(&(objectClass=groupOfNames)(cn=no-match))")
        with local(files,**cfg) as api:
            pair(call(api,"/v2/login",data=login))
            assert sql(membership)==""
            client(api,token)(f"/projects/{pid}",code=403)
            assert sql(f"SELECT count(*) FROM subscriptions WHERE user_id={uid} AND entity_id={pid}")=="0"
            print("PASS removed group revokes current access and dependent follows")
        for override in [
            {"ASTERING_AUTH_LDAP_VERIFYTLS":"false"},
            {"ASTERING_AUTH_LDAP_USETLS":"false","ASTERING_AUTH_LDAP_HOST":"directory.invalid"},
            {"ASTERING_AUTH_LDAP_USERFILTER":"(uid=*)"},
            {"SSL_CERT_FILE":str(work/"untrusted.pem")},
        ]:
            with local(files,**{**cfg,**override},fail=True):
                pass
        print("PASS cleartext remote, invalid filter and untrusted LDAP rejected")


if __name__=="__main__":
    with identity["servers"]() as (go,base), tempfile.TemporaryDirectory() as work:
        run(go,base,Path(work))
