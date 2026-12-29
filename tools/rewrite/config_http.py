"""Synthetic old/new YAML loading. No host configuration directory is searched."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
from secrets import token_urlsafe
import socket
import time
import subprocess as sp
from tempfile import TemporaryDirectory
from restore import database, verify_lab, created, lab, out, drive, ROOT

BIN=ROOT/"server/target"/os.environ.get("ASTERING_TEST_PROFILE","debug")/"astering"
IMAGE="astering:v2.7.1-aster.81"


@contextmanager
def legacy(db,stage):
    assert db in created
    # Unlike a Compose overlay, no environment credentials shadow the YAML.
    for path in (stage,*stage.rglob("*")):
        os.chown(path,1000,1000)
    container=sp.check_output(["docker","run","--pull","never","-d","--network",lab["NETWORK"],
                  "--mount",f"type=bind,src={stage},dst=/fixture",
                  "-e","VIKUNJA_SERVICE_ROOTPATH","-e","VIKUNJA_DATABASE_PATH",
                  IMAGE,"--config","/fixture/site.yml","web"],text=True,env={"PATH":os.environ["PATH"]}).strip()
    try:
        ip=lab["address"](container)
        for _ in range(60):
            if not ip or out("docker","inspect","-f","{{.State.Running}}",container)!="true":
                # Never emit logs: upstream failures can contain deployment values.
                raise RuntimeError("The isolated .81 process failed to start")
            try:
                with socket.create_connection((ip,3456),timeout=.5):
                    break
            except OSError:
                time.sleep(.15)
        else:
            raise TimeoutError(".81 startup timed out")
        base=f'http://{ip}:3456/api'
        lab["wait_for_service"](base)
        yield base
    finally:
        try:
            sp.run(["docker","stop","-t","6",container],check=True,stdout=sp.DEVNULL)
        finally:
            sp.run(["docker","rm","-v",container],check=True,stdout=sp.DEVNULL)


def run(db,stage):
    data=stage/"private"
    files=data/"uploads"
    files.mkdir(parents=True)
    file=stage/"site.yml"
    current=stage/"config.yml"
    secret=token_urlsafe(49)
    password=token_urlsafe(30)
    (data/"signing").write_text(secret+"\n")
    (data/"pgpass").write_text(os.environ["LAB_PASSWORD"]+"\n")
    (data/"banner").write_text("Approved notice\n")
    yaml=f"""service:
  rootpath: private
  secret:
    file: signing
  publicurl: {lab["ORIGIN"]}/
  interface: ":3456"
  enableregistration: false
  enablepublicteams: true
  enablelinksharing: false
  enabletaskcomments: false
  maxitemsperpage: 27
  motd: "Observation 81"
auth:
  local:
    enabled: true
database:
  type: postgres
  host: db
  user: lab
  password:
    file: pgpass
  database: {db}
  sslmode: disable
files:
  type: local
  basepath: uploads
  maxsize: 3MB
mailer:
  enabled: false
ratelimit:
  store: keyvalue
keyvalue:
  type: memory
redis:
  enabled: false
  host: "localhost:6379"
  password: ""
  db: 0
"""
    file.write_text(yaml)
    current.write_text(f"database: fake-{secret}\n")
    env={"ASTERING_DATABASE_HOST":os.environ["LAB_PG"]+":5432"}
    def cli(*args,extra=None,fail=False,stdin=None):
        proc=sp.run([BIN,*args],text=True,input=stdin,cwd=stage,capture_output=True,timeout=30,env={**env,**(extra or {})})
        assert all(v not in proc.stdout+proc.stderr for v in [secret,password,os.environ["LAB_PASSWORD"]])
        assert (proc.returncode!=0)==fail,(args[0],proc.returncode)
        return proc.stdout

    @contextmanager
    def candidate(extra=None):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            listen=f"127.0.0.1:{sock.getsockname()[1]}"
        proc=sp.Popen([BIN,"web","--config",str(file)],env={**env,"ASTERING_SERVICE_INTERFACE":listen,**(extra or {})},
                      stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        try:
            base=f"http://{listen}/api"
            lab["wait_for_service"](base)
            assert proc.poll() is None
            yield base
        finally:
            proc.terminate()
            proc.wait(timeout=12)

    def verify(base,motd):
        info=lab["call"](base,"/v2/info").json()
        assert info["max_items_per_page"]==27 and info["motd"]==motd
        assert info["public_teams_enabled"] and not info["link_sharing_enabled"]
        assert not info["task_comments_enabled"] and not info["auth"]["local"]["registration_enabled"]
        assert secret not in json.dumps(info)
        return info["max_file_size"]

    def login(base):
        return lab["call"](base,"/v2/login",data={"username":"researcher","password":password}).json()["token"]

    cli("doctor",fail=True)
    cli("--config","bad.yml","doctor",fail=True)
    cli("--config",str(file),"migrate","init")
    assert "All checks passed" in cli("doctor","--config=site.yml")
    cli("doctor","--config=site.yml",fail=True,extra={"VIKUNJA_REDIS_ENABLED":"true"})
    assert "All checks passed" in cli("doctor","--config=site.yml",extra={
        "VIKUNJA_REDIS_ENABLED":"true","ASTERING_REDIS_ENABLED":"false"
    })
    # Keep even a failed test confined to the assigned lab address.
    address=os.environ["LAB_PG"]
    explicit=f"postgres://lab:{os.environ['LAB_PASSWORD']}@config.fixture.invalid:5432/{db}?sslmode=disable"
    for conflict in ({"ASTERING_DATABASE_HOST":"config.fixture.invalid:5432"},{"DATABASE_URL":explicit}):
        probe=sp.run([BIN,"doctor","--config=site.yml"],cwd=stage,text=True,capture_output=True,
                     env={**env,**conflict,"PGHOSTADDR":address},timeout=30)
        assert probe.returncode!=0 and "PGHOSTADDR" in probe.stderr
        assert all(value not in probe.stderr+probe.stdout for value in (secret,address,"config.fixture.invalid",os.environ["LAB_PASSWORD"]))
    for extra in ({"PGHOSTADDR":address},{"DATABASE_URL":explicit+"&hostaddr="+address,"PGHOSTADDR":address}):
        assert "All checks passed" in cli("doctor","--config=site.yml",extra=extra)
    print("PASS explicit PostgreSQL target, matching inherited address and intentional URL hostaddr")
    cli("user","create","-u","researcher","-e","lab@example.test","--password-stdin",
        "--config",str(file),stdin=password+"\n")
    print("PASS explicit YAML only, relative root and .file, credentials omitted from output")

    with legacy(db,stage) as go:
        limit=verify(go,"Observation 81")
        bearer=login(go)
        v81=drive["client"](go,bearer)
        uid=v81("/user").json()["id"]
    with candidate() as rust:
        assert verify(rust,"Observation 81")==limit
        user=drive["client"](rust,bearer)
        assert user("/user").json()["id"]==uid
        token=login(rust)
        project=user("/projects",body={"title":"Probe"},code=201).json()["id"]
        task=user(f"/projects/{project}/tasks",body={"title":"Picture"},code=201).json()["id"]
        record=user(f"/tasks/{task}/attachments",files={"files":("fixture.png",drive["png"](),"image/png")},code=201)
        attached=record.json()["success"][0]
        assert (files/str(attached["file"]["id"])).read_bytes()==drive["png"]()
    with legacy(db,stage) as go:
        older=drive["client"](go,token)
        assert older("/user").json()["id"]==uid
        assert older(f"/tasks/{task}/attachments/{attached['id']}").content==drive["png"]()
    print("PASS same .81 and Rust config, reciprocal JWT and file access, server flags and limits")
    with candidate({"VIKUNJA_SERVICE_MOTD":"Legacy override"}) as rust:
        verify(rust,"Legacy override")
    with candidate({"VIKUNJA_SERVICE_MOTD":"Legacy","ASTERING_SERVICE_MOTD":"Current"}) as rust:
        verify(rust,"Current")
    with candidate({"ASTERING_SERVICE_MOTD":"Old","ASTERING_SERVICE_MOTD_FILE":"$NOTICE_FILE","NOTICE_FILE":"banner"}) as rust:
        verify(rust,"Approved notice")
    print("PASS file indirection, ASTERING and VIKUNJA precedence")
    providers=stage/"provider.yml"
    providers.write_text(yaml.replace("auth:\n","""auth:
  openid:
    enabled: true
    providers:
      campus_login:
        authurl: https://issuer.example.test
        clientid: '0142'
        name: Fixture
        forceuserinfo: true
        clientsecret:
          file: signing
"""))
    assert "network not probed" in cli("--config","provider.yml","doctor",extra={
        "VIKUNJA_AUTH_OPENID_PROVIDERS_CAMPUS_LOGIN_FORCEUSERINFO":"False"
    })
    cli("--config","provider.yml","doctor",fail=True,extra={
        "ASTERING_AUTH_OPENID_PROVIDERS_CAMPUS_LOGIN_CLIENTSECRET_FILE":"missing"
    })
    print("PASS OpenID field types, nested aliases and secret files without network access")
    broken=stage/"broken.yml"
    for raw in [
        yaml+"unknown: "+secret, yaml+"service: {motd: duplicate}",yaml+"---\n{}\n",
        yaml.replace("redis:\n  enabled: false","redis:\n  enabled: true"),
        yaml.replace("store: keyvalue","store: memory").replace("type: memory","type: redis"),
        yaml.replace("type: local","type: unknown"),yaml.replace("file: signing","file: missing"),
        yaml.replace("file: signing","file: missing-"+secret),
        yaml.replace("file: signing","file: !include signing"),yaml+"#"+("x"*524289),
    ]:
        broken.write_text(raw)
        cli("--config","broken.yml","doctor",fail=True)
    cli("--config","site.yml","--config=site.yml","doctor",fail=True)
    linked=stage/"link.yml"
    linked.symlink_to(file)
    cli("--config","link.yml","doctor",fail=True)
    print("PASS malformed, duplicate, dangling, unsupported, oversized and symlink input rejected")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        run(db,Path(work))
