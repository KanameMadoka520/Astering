"""Private, synthetic-only SMTP migration and system counters. No mail is sent."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
import os
import runpy
import secrets
import shutil
import socket
import subprocess
import tempfile
import time

src=Path(__file__).resolve().parents[1]
drive=runpy.run_path(str(src/"drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]
issue=runpy.run_path(str(src/"tokens/interop.py"))["issue"]
exchange=runpy.run_path(str(src/"shares/interop.py"))["exchange"]
mail="/system/mail-settings"
access="/system/settings-access"
status="/system/status"
name=".tcymc-smtp.enc"
admins="ASTERING_SETTINGS_ADMIN_IDS"
legacy="TCYMC_SETTINGS_ADMIN_IDS"


@contextmanager
def local(root, *, fail=False, **extra):
    assert sql("SELECT current_database()")=="identity"
    binary=identity["ROOT"]/"server/target"/os.environ.get("ASTERING_TEST_PROFILE","debug")/"astering"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        listen=f"127.0.0.1:{sock.getsockname()[1]}"
    env={
        "DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity",
        "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
        "ASTERING_FILES_BASEPATH":str(root),
        "ASTERING_SERVICE_INTERFACE":listen,
        "ASTERING_SERVICE_PUBLICURL":identity["ORIGIN"]+"/",
        "ASTERING_SERVICE_ENABLEREGISTRATION":"true",
        **extra,
    }
    process=subprocess.Popen([binary],env=env,stdout=subprocess.DEVNULL)
    try:
        if fail:
            assert process.wait(timeout=10)!=0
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


@contextmanager
def previous(uid,root,*,load=False):
    # Only the named synthetic fixture is copied between processes. The old
    # container sees a new private directory, not the workspace or host data.
    assert sql("SELECT current_database()")=="identity"
    assert identity["output"]("docker","network","inspect","-f","{{.Internal}}",identity["NETWORK"])=="true"
    with tempfile.TemporaryDirectory() as temp:
        mounted=Path(temp)
        copied=mounted/name
        if load:
            shutil.copyfile(root/name,copied)
            copied.chmod(0o600)
        who=os.getuid() or 1000
        if not os.getuid():
            os.chown(mounted,who,who)
            if load:
                os.chown(copied,who,who)
        cid=identity["output"](*identity["COMPOSE"],"run","--rm","--no-deps","--pull","never","-d",
            "--user",f"{who}:{who}","-v",f"{temp}:/test-mail","-e","ASTERING_FILES_BASEPATH=/test-mail",
            "-e","ASTERING_DATABASE_DATABASE=identity","-e",f"{admins}={int(uid)}","baseline")
        try:
            go=f"http://{identity['address'](cid)}:3456/api"
            identity["wait_for_service"](go)
            yield go
            if not load:
                assert copied.is_file() and not copied.is_symlink() and copied.stat().st_size<=65536
                shutil.copyfile(copied,root/name)
                (root/name).chmod(0o600)
        finally:
            subprocess.run(["docker","stop","-t","5",cid],check=True,stdout=subprocess.DEVNULL)


def checks(go,base,root,accounts):
    (uid,_,token,_),(other,_,second,_)=accounts
    old,owner,reader=client(go,token),client(base,token),client(base,second)
    p=owner("/projects",body={"title":"Site controls"},code=201).json()["id"]
    link=owner(f"/projects/{p}/shares",body={"permission":2},code=201).json()
    visitor=client(base,exchange(base,link))
    scoped=client(base,issue(owner,{"projects":["read_one"]})["token"])
    for actor in [visitor,scoped,client(base,None)]:
        for path in [mail,access,status]:
            actor(path,code=401)
        actor(mail,body={},code=401)
    for endpoint in [owner,old,reader]:
        assert endpoint(access).json()["can_manage_mail"] is False
        endpoint(mail,code=403)
        if endpoint!=old:
            endpoint(mail,body={},code=403)
    with local(root,**{admins:"",legacy:str(uid),"ASTERING_SUPERADMIN_IDS":str(uid)}) as api:
        denied=client(api,token)
        assert not denied(access).json()["can_manage_mail"]
        denied(mail,code=403)
        denied(mail,body={},code=403)
    print("ok • active humans only, no guest or API key telemetry; explicit empty list revokes legacy grants, superadmin independent")

    (root/"bytes").write_bytes(b"x"*4096)
    (root/"cycle").symlink_to(root)
    with local(root,**{legacy:str(uid)}) as api:
        user,second_user=client(api,token),client(api,second)
        assert user(access).json()["can_manage_mail"] and not second_user(access).json()["can_manage_mail"]
        a=user(status)
        assert "no-store" in a.headers["cache-control"]
        snapshot=a.json()
        assert second_user(status).json()==snapshot
        prev=old(status).json()
        assert set(prev)==set(snapshot)
        assert set(prev["application"])==set(snapshot["application"])
        assert snapshot["healthy"] and snapshot["scope"]=="host"
        assert snapshot["application"]["gpu_percent"] is None
        assert snapshot["cpu_percent"] is None
        if not snapshot["host_metrics_available"]:
            assert not snapshot["load_average"] and snapshot["memory_total"] is None
        assert snapshot["disk_total"]>snapshot["disk_used"]>=0
        time.sleep(5.2)
        next_sample=user(status).json()
        assert next_sample["sampled"]!=snapshot["sampled"]
        storage=next_sample["application"]["storage"]
        assert storage["sampled"] and storage["files_bytes"]==4096 and storage["database_bytes"]>0
        assert not storage["refreshing"]
    print("ok • .81 metric shape, 5s cross-user cache, bounded private storage aggregate, no invented host or GPU counters")

    private=secrets.token_urlsafe(27)
    config={"enabled":False,"host":"relay.invalid","port":587,"from_email":"Test <no-reply@example.test>",
        "auth_type":"login","username":"fixture","password":private,"clear_password":False,
        "tls_mode":"starttls","skip_tls_verify":False,"revision":0}
    with previous(uid,root) as previous_api:
        prior=client(previous_api,token)
        assert prior(access).json()["can_manage_mail"]
        with local(root,**{admins:str(uid)}) as api:
            candidate=client(api,token)
            assert identity["normalized"](candidate(mail))==identity["normalized"](prior(mail))
            assert identity["normalized"](candidate(access))==identity["normalized"](prior(access))
        saved=identity["normalized"](prior(mail,body=config,code=201))
        assert saved["revision"]==1 and saved["has_password"]
        assert private not in repr(saved) and "password" not in saved
    record=root/name
    assert private.encode() not in record.read_bytes()
    with local(root,**{admins:str(uid)}) as first,local(root,**{admins:str(uid)}) as second_api:
        c1,c2=client(first,token),client(second_api,token)
        assert identity["normalized"](c1(mail))==saved
        assert "no-store" in c1(mail).headers["cache-control"]
        client(first,second)(mail,code=403)
        print("ok • legacy settings and .81 ciphertext readable without exposing credentials")
        form={**config,"revision":1,"password":""}
        for field,value,code in [("host","https://invalid",400),("host","new.invalid",400),("username","other",400),
                ("from_email","bad example.com",400),("port",0,422),("tls_mode","unsecured",422),("password","x"*4097,422)]:
            c1(mail,body={**form,field:value},code=code)
        assert c2(mail).json()["revision"]==1
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses=list(pool.map(lambda fn:fn(mail,body={**form,"enabled":True},code=None),[c1,c2]))
        assert sorted(r.status_code for r in responses)==[201,409]
        assert c1(mail).json()==c2(mail).json()
        assert c1(mail).json()["revision"]==2
        assert record.stat().st_mode & 0o777==0o600
        assert private.encode() not in record.read_bytes()
        print("ok • two concurrent processes, optimistic revision, host/credential changes and validation rules")
        # No SMTP transport exists in this isolated worker. A newly enabled
        # policy must not auto-activate an account in either existing process.
        for server in [first,second_api]:
            label="mail-"+secrets.token_hex(7)
            client(server,None)("/register",body={"username":label,"email":label+"@example.test","password":secrets.token_hex(13)},code=503)
            assert sql(f"SELECT count(*) FROM users WHERE username='{label}'")=="0"
        c1(mail,body={**form,"revision":2,"enabled":True,"clear_password":True},code=400)
        final=identity["normalized"](c2(mail,body={**form,"revision":2,"enabled":False,"port":465,"tls_mode":"tls"},code=201))
        assert final["has_password"] and final["revision"]==3
        assert drive["acl"]["register"](first)[0]>0
        print("ok • live policy on both workers, unavailable queue rolls registration back, disabled policy permits local registration")

    with previous(uid,root,load=True) as prior:
        old_again=client(prior,token)
        assert identity["normalized"](old_again(mail))==final
        old_again(mail,body={**form,"revision":3,"host":"changed.invalid"},code=400)
    print("ok • Rust → .81 encrypted override, password preservation, same-host guard and rollback reader")

    with local(root,**{admins:str(uid)}) as api:
        actor=client(api,token)
        cleared=actor(mail,body={**form,"revision":3,"clear_password":True},code=201).json()
        assert not cleared["has_password"] and cleared["revision"]==4
        backup=record.read_bytes()
        record.write_bytes(backup[:32])
        actor(mail,code=500)
        actor(mail,body={**form,"revision":4},code=500)
        with local(root,fail=True):
            pass
        record.write_bytes(backup)
        with local(root,fail=True,ASTERING_SERVICE_SECRET=secrets.token_hex(32)):
            pass
        record.unlink()
        actor(mail,code=500)
        saved_copy=root/"ciphertext"
        saved_copy.write_bytes(backup)
        record.symlink_to(saved_copy)
        actor(mail,code=500)
        actor(mail,body={**form,"revision":4},code=500)
        assert saved_copy.read_bytes()==backup
    print("ok • explicit clear, damaged or missing ciphertext, wrong secret and symlink rejection")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        accounts=[drive["acl"]["register"](base) for _ in range(2)]
        with tempfile.TemporaryDirectory() as root:
            checks(go,base,Path(root),accounts)
