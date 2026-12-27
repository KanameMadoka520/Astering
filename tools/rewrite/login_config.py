"""Login flags, legacy signing-key fallback and local-only SMTP warnings."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack
from pathlib import Path
from queue import Queue
from secrets import token_urlsafe
from socketserver import ThreadingTCPServer
from tempfile import TemporaryDirectory
from threading import Thread
import json
import os
import subprocess as sp
import time

from config_http import legacy
from mail_http import Relay
from restore import database, dump, restore, verify_lab, lab, created
from traffic_http import BIN, candidate, config, login, redis_fixture, request, sql


@contextmanager
def yaml_server(db, stage, site, extra=None):
    assert db in created
    listen=config(db,stage)["ASTERING_SERVICE_INTERFACE"]
    env={"ASTERING_DATABASE_HOST":os.environ["LAB_PG"]+":5432",
         "ASTERING_SERVICE_INTERFACE":listen, **(extra or {})}
    proc=sp.Popen([BIN,"web","--config",str(site)],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    try:
        base=f"http://{listen}"
        lab["wait_for_service"](base+"/api")
        assert proc.poll() is None
        yield base
    finally:
        proc.terminate()
        proc.wait(timeout=12)


def check_flags(db,stage,files):
    key=token_urlsafe(45)
    site=stage/"site.yml"
    text=f"""service:
  rootpath: private
  secret: ""
  jwtsecret: {json.dumps(key)}
  publicurl: {lab["ORIGIN"]}/
  interface: ":3456"
  enableregistration: "False"
  enablepublicteams: 1
  enablelinksharing: "0"
  enableopenidteamusersearch: "1"
  motd: "0"
auth:
  local:
    enabled: "True"
database:
  type: postgres
  host: db
  user: lab
  password: {json.dumps(os.environ["LAB_PASSWORD"])}
  database: {db}
  sslmode: disable
files:
  type: local
  basepath: uploads
"""
    site.write_text(text)
    sql(db,"DELETE FROM team_members WHERE user_id=(SELECT id FROM users WHERE username='visitor')")
    def inspect(host,token):
        info=request(host,"/api/v2/info").json()
        assert info["motd"]=="0" and info["public_teams_enabled"] is True
        assert info["link_sharing_enabled"] is False
        assert info["auth"]["local"]["enabled"] and not info["auth"]["local"]["registration_enabled"]
        assert request(host,"/api/v2/user",token=token).json()["username"]=="mapper"
        assert not request(host,"/api/v2/users?q=visitor",token=token).json()["items"]
    with legacy(db,stage) as go:
        old=login(go.removesuffix("/api"))
        inspect(go.removesuffix("/api"),old)
    with yaml_server(db,stage,site) as host:
        inspect(host,old)
        new=login(host)
    with legacy(db,stage) as go:
        inspect(go.removesuffix("/api"),new)
    print("PASS .81 and Rust accept the same legacy signing key with empty primary, public and restricted directory flags")
    options=dict(SERVICE_SECRET="",SERVICE_JWTSECRET=key,SERVICE_MOTD="0",AUTH_LOCAL_ENABLED="1",
            SERVICE_ENABLEPUBLICTEAMS="T",SERVICE_ENABLELINKSHARING="0",SERVICE_ENABLEOPENIDTEAMUSERSEARCH="1")
    with candidate(db,files,**options) as host:
        inspect(host,old)
    with yaml_server(db,stage,site,{"VIKUNJA_AUTH_LOCAL_ENABLED":"0"}) as host:
        assert not request(host,"/api/v2/info").json()["auth"]["local"]["enabled"]
        assert login(host,None).status_code in (401,403,404,405)
    with yaml_server(db,stage,site,{"ASTERING_SERVICE_SECRET":token_urlsafe(47)}) as host:
        request(host,"/api/v2/user",401,token=old)
        assert request(host,"/api/v2/user",token=login(host)).json()["username"]=="mapper"
    print("PASS direct environment, explicit primary wins, disabled local login and distinct legacy credentials")
    def fails(raw):
        site.write_text(raw)
        proc=sp.run([BIN,"--config",str(site),"doctor"],env={"ASTERING_DATABASE_HOST":os.environ["LAB_PG"]+":5432"},
                    capture_output=True,timeout=12)
        assert proc.returncode!=0
        for secret in [key,os.environ["LAB_PASSWORD"]]:
            assert secret.encode() not in proc.stdout+proc.stderr
    (files.parent/"empty").write_text("")
    for invalid in [
        text.replace('secret: ""','secret: " "'),
        text.replace('secret: ""','secret: {file: empty}'),
        text.replace('secret: ""','secret: {file: unavailable}'),
        text.replace('enableopenidteamusersearch: "1"','enableopenidteamusersearch: "2"'),
        text.replace('enablepublicteams: 1','enablepublicteams: "not-a-boolean"'),
        text.replace('enabled: "True"','enabled: ""'),
        text.replace(json.dumps(key),'""'),
        text.replace("  jwtsecret: "+json.dumps(key)+"\n",""),
    ]:
        fails(invalid)
    print("PASS missing, blank, malformed, missing-file and ambiguous deployment settings refused without secrets")


def diagnostics(db,files):
    def doctor(**settings):
        result=sp.run([BIN,"doctor"],env=config(db,files,**settings),capture_output=True,timeout=25)
        assert result.returncode==0
        assert b"legacy-duplicate" not in result.stdout+result.stderr
        return result.stdout
    disabled=doctor(AUTH_LOCAL_ENABLED="0")
    assert b"No interactive sign-in method enabled" in disabled
    assert b"local accounts with ambiguous login names" not in disabled
    sql(db,"""UPDATE users SET email='legacy-duplicate@example.test' WHERE username='visitor';
      INSERT INTO users (username,email,issuer,status,created,updated)
      VALUES ('legacy-duplicate@example.test','archived@example.test','local',2,now(),now())""")
    regular=doctor()
    assert b"No interactive sign-in method enabled" not in regular
    assert b"local accounts with ambiguous login names=1" in regular
    with candidate(db,files) as host:
        body={"username":"legacy-duplicate@example.test","password":os.environ["LAB_LOGIN"]}
        request(host,"/api/v2/login",403,data=body)
        request(host,"/api/v2/login",200,data={**body,"username":"visitor"})
    print("PASS read-only login diagnostics, no interactive providers, ambiguous cross-account identifier refused")


def warnings(db,stage,files,port,inbox,shared):
    assert db in created
    settings=dict(RATELIMIT_NOAUTHLIMIT="50",JOBS_MAIL="1",MAILER_ENABLED="1",
                  MAILER_HOST="127.0.0.1",MAILER_PORT=str(port),MAILER_AUTHTYPE="none",
                  MAILER_FROMEMAIL="sender@example.test")
    with ExitStack() as stack:
        if shared:
            redis_settings,redis=stack.enter_context(redis_fixture(stage))
            settings.update(redis_settings)
        first=stack.enter_context(candidate(db,files,**settings))
        other=stack.enter_context(candidate(db,files,**settings)) if shared else first
        bad=token_urlsafe(17)
        def attempt(host,name="visitor",success=False):
            body={"username":name,"password":os.environ["LAB_LOGIN"] if success else bad}
            res=request(host,"/api/v2/login",200 if success else 403,data=body)
            if not success:
                assert res.json()["code"]==1011
        attempt(first,"never-enrolled")
        attempt(first)
        attempt(other)
        attempt(other,success=True)
        attempt(first)
        attempt(other,"guest@example.test")
        assert inbox.empty()
        attempt(first)
        message=inbox.get(timeout=8)
        assert "Failed sign-in attempts" in str(message["Subject"])
        assert "guest@example.test" in str(message["To"])
        assert bad not in message.get_body().get_content()
        for host in (other,first,other):
            attempt(host)
        if shared:
            entries=redis("keys","astering:password-warning:v1:*").splitlines()
            assert len(entries)==1 and 0<int(redis("ttl",entries[0]))<=900
            assert len(entries[0].split(":")[-1])==64
            assert redis("get",entries[0])=="3"
        attempt(first,success=True)
        if shared:
            assert redis("exists",entries[0])=="0"
        assert inbox.empty()
        with ThreadPoolExecutor(max_workers=2) as workers:
            list(workers.map(attempt,[first,other,first,other]))
        assert "Failed sign-in attempts" in str(inbox.get(timeout=8)["Subject"])
    assert inbox.empty()
    print("PASS", "two processes and isolated Redis" if shared else "memory",
          "three incorrect passwords, success reset, quiet interval and concurrent warning via local-only SMTP")


def main():
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        stage=Path(work)
        pg=stage/"base"
        restore(db,pg,dump("reference",pg))
        pg.unlink()
        files=stage/"private"/"uploads"
        files.mkdir(parents=True)
        check_flags(db,stage,files)
        diagnostics(db,files)
        sql(db,"UPDATE users SET email='guest@example.test' WHERE username='visitor'")
        with ThreadingTCPServer(("127.0.0.1",0),Relay) as smtp:
            smtp.queue=Queue()
            Thread(target=smtp.serve_forever,daemon=True).start()
            try:
                for shared in (False,True):
                    warnings(db,stage,files,smtp.server_address[1],smtp.queue,shared)
            finally:
                smtp.shutdown()


if __name__=="__main__":
    main()
