"""One disposable private PostgreSQL server, no existing database is edited.
Exercise mTLS with real certificates, expiry and idle slots over live HTTP.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time

from config_http import IMAGE, BIN
from defaults_http import enroll
from restore import verify_lab, lab, out

PG="postgres:15.20-alpine"


def certificate(root,client,name,subject,extensions):
    work=client if name=="client" else root
    def openssl(*cmd):
        sp.run(["openssl",*cmd],cwd=root,stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=12,check=True)
    key=work/(name+".key")
    openssl("req","-new","-nodes","-subj","/CN="+subject,"-newkey","ec",
        "-pkeyopt","ec_paramgen_curve:prime256v1","-keyout",key,"-out",name+".csr")
    if name in ("ca","untrusted"):
        ca=["-signkey",key]
    else:
        ca=["-CA","ca.crt","-CAkey","ca.key","-CAcreateserial"]
    rules=root/(name+".cnf")
    rules.write_text(extensions+"\n")
    openssl("x509","-req","-in",name+".csr",*ca,"-extfile",rules,"-days","1","-sha256","-out",work/(name+".crt"))


def eventually(check):
    for _ in range(90):
        try:
            if check():
                return
        except sp.CalledProcessError:
            pass
        time.sleep(.1)
    raise RuntimeError("Timed out waiting for isolated PostgreSQL")


@contextmanager
def database(root,client):
    fixture=root/"server"
    fixture.mkdir()
    sock=root/"socket"
    sock.mkdir()
    command="""while [ ! -f /test/ready ]; do sleep 0.1; done
exec docker-entrypoint.sh postgres -c ssl=on -c ssl_ca_file=/test/ca.crt \
    -c ssl_cert_file=/test/server.crt -c ssl_key_file=/test/server.key \
    -c hba_file=/test/pg_hba.conf -c unix_socket_directories='/var/run/postgresql,/unix'"""
    container=out("docker","run","--rm","--pull","never","-d","--network",lab["NETWORK"],"--memory=256m",
                  "--tmpfs","/var/lib/postgresql/data:size=192m",
                  "-v",str(fixture)+":/test:ro","-v",str(sock)+":/unix",
                  "-e","POSTGRES_USER=lab","-e","POSTGRES_PASSWORD_FILE=/test/bootstrap",
                  "--entrypoint","/bin/sh",PG,"-c",command)
    try:
        db_address=lab["address"](container)
        pg_uid=int(out("docker","exec",container,"id","-u","postgres"))
        os.chown(sock,pg_uid,pg_uid)
        for name in ("ca","untrusted"):
            certificate(root,client,name,"Private "+name,"basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign")
            (client/(name+".crt")).write_bytes((root/(name+".crt")).read_bytes())
        certificate(root,client,"server","ephemeral",
            "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:"+db_address+",DNS:db.fixture.invalid")
        certificate(root,client,"client","lab","basicConstraints=critical,CA:FALSE\nextendedKeyUsage=clientAuth")
        for path in ["server.crt","server.key","ca.crt"]:
            (fixture/path).write_bytes((root/path).read_bytes())
        (fixture/"pg_hba.conf").write_text("local all all trust\nhostssl all all 0.0.0.0/0 cert\n")
        (fixture/"bootstrap").write_text(secrets.token_urlsafe(34))
        for path in [fixture,*fixture.iterdir()]:
            os.chown(path,pg_uid,pg_uid)
        (fixture/"ready").touch()
        psql=["docker","exec",container,"psql","-X","-U","lab","-d","lab","-qAt","-v","ON_ERROR_STOP=1"]
        def sql(statement):
            return sp.check_output([*psql,"-c",statement],timeout=9,text=True,stderr=sp.DEVNULL).strip()
        eventually(lambda: sql("select current_database()")=="lab")
        eventually(lambda: sql("select current_setting('ssl')")=="on")
        eventually(lambda: sql("show listen_addresses")!="")
        yield db_address,sql,sock
    finally:
        sp.run(["docker","stop","-t","5",container],stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=12)


def check(folder,db,sql,sock):
    credentials=secrets.token_urlsafe(46)
    profile=folder/"site.yml"
    profile.write_text(f"""service:
  rootpath: .
  secret: {credentials}
  interface: ":3456"
  publicurl: {lab["ORIGIN"]}/
  enableregistration: true
database:
  type: postgres
  host: {db}
  user: lab
  database: lab
  sslmode: verify-full
  sslcert: client.crt
  sslkey: client.key
  sslrootcert: ca.crt
  maxopenconnections: 4
  maxidleconnections: 1
  maxconnectionlifetime: 1800000
files:
  basepath: uploads
""")
    (folder/"uploads").mkdir()
    for path in [folder,*folder.iterdir()]:
        os.chown(path,1000,1000)
    # The legacy CLI reads certificate filenames relative to its working
    # directory. Neither app sees the server key or temporary certificate CA.
    legacy=["docker","run","--rm","--pull","never","--network",lab["NETWORK"],
            "-v",str(folder)+":/fixture","-w","/fixture","-e","VIKUNJA_SERVICE_ROOTPATH","-e","VIKUNJA_DATABASE_PATH",
            IMAGE,"--config","/fixture/site.yml","healthcheck"]
    proc=sp.run(legacy,capture_output=True,timeout=60,env={"PATH":os.environ["PATH"]})
    if proc.returncode:
        raise RuntimeError("Legacy server could not use private certificates")
    assert sql("select to_regclass('users')")=="users"
    print("PASS isolated .81 mTLS client, certificate-only network rule, PostgreSQL initialized")
    def cli(valid=True,command="healthcheck",**values):
        proc=sp.run([BIN,command,"--config",str(profile)],
             env={"ASTERING_DATABASE_"+name:val for name,val in values.items()},
             timeout=10,text=True,capture_output=True)
        assert not any(part in proc.stderr+proc.stdout for part in (credentials,"PRIVATE KEY"))
        assert (proc.returncode==0)==valid,list(values)
    cli()
    cli(SSLMODE="require")
    cli(False,SSLCERT="")
    cli(False,SSLKEY="")
    cli(False,SSLMODE="prefer")
    cli(False,SSLROOTCERT="untrusted.crt")
    cli(False,SSLROOTCERT="untrusted.crt",SSLMODE="require")
    cli(False,MAXIDLECONNECTIONS="-1")
    cli(False,MAXCONNECTIONLIFETIME="not-a-duration")
    cli(HOST=str(sock),SSLMODE="disable",SSLKEY="",SSLCERT="",SSLROOTCERT="")
    print("PASS verified server and client chain, unknown CA and incomplete pairs refused, Unix PG socket")

    @contextmanager
    def rust(*,url=None,**values):
        with socket.socket() as test:
            test.bind(("127.0.0.1",0))
            listen="127.0.0.1:"+str(test.getsockname()[1])
        extra={"ASTERING_DATABASE_"+key:value for key,value in values.items()}
        if url:
            extra["DATABASE_URL"]=url
        proc=sp.Popen([BIN,"web","--config",str(profile)],
                env={**extra,"ASTERING_SERVICE_INTERFACE":listen},stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        try:
            base=f"http://{listen}/api"
            lab["wait_for_service"](base)
            assert proc.poll() is None
            yield base
        finally:
            proc.terminate()
            proc.wait(timeout=10)

    clients=" FROM pg_stat_activity WHERE usename='lab' AND client_addr IS NOT NULL"
    def count():
        return int(sql("SELECT count(*)"+clients))
    with rust() as base:
        uid,token,user=enroll(base,"database")
        eventually(lambda: count()==1)
        assert sql("SELECT count(*) FROM pg_stat_ssl WHERE ssl AND client_dn='/CN=lab'")=="1"
        with ThreadPoolExecutor(max_workers=10) as workers:
            # One server created for this test alone. Never lock existing lab
            # or deployment tables. The waiting requests really use four slots.
            blocker=workers.submit(sql,"BEGIN; LOCK TABLE users IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(1.7); COMMIT")
            eventually(lambda: sql("SELECT EXISTS(SELECT FROM pg_locks WHERE relation='users'::regclass AND mode='AccessExclusiveLock' AND granted)")=="t")
            jobs=[workers.submit(user,"/user") for _ in range(8)]
            eventually(lambda: count()==4)
            assert all(job.result().json()["id"]==uid for job in jobs)
            blocker.result()
        eventually(lambda: count()==1)
    print("PASS live HTTP mTLS, max four DB sessions for eight readers, retained one when idle")
    # One private destination and one cert. The dial address is explicit, but
    # the configured DNS identity still has to match the server certificate.
    by_name=f"postgres://lab@db.fixture.invalid/lab?sslmode=verify-full&hostaddr={db}"
    with rust(url=by_name) as base:
        assert lab["call"](base,"/v2/user",token=token).json()["id"]==uid
        assert sql("SELECT count(*) FROM pg_stat_ssl WHERE ssl AND client_dn='/CN=lab'")=="1"
    for url,extra,allowed in (
        (by_name, {}, True),
        (by_name, {"PGHOSTADDR":db}, True),
        (by_name.replace("db.fixture.invalid","other.fixture.invalid"), {}, False),
        (by_name, {"ASTERING_DATABASE_SSLROOTCERT":"untrusted.crt"}, False),
        (by_name.split("&hostaddr=")[0], {"PGHOSTADDR":db}, False),
    ):
        probe=sp.run([BIN,"healthcheck","--config",str(profile)],
                     env={"DATABASE_URL":url,**extra},timeout=10,text=True,capture_output=True)
        assert not any(part in probe.stderr+probe.stdout for part in (credentials,"PRIVATE KEY"))
        assert (probe.returncode==0)==allowed, (allowed, list(extra))
        if not allowed and "PGHOSTADDR" in extra:
            assert "PGHOSTADDR" in probe.stderr
    print("PASS explicit PG hostaddr with DNS SAN via HTTP and CLI, wrong name, CA and inherited override refused")
    with rust(MAXIDLECONNECTIONS="0") as base:
        lab["call"](base,"/v2/user",token=token)
        eventually(lambda: count()==0)
        lab["call"](base,"/v2/user",token=token)
    with rust(MAXCONNECTIONLIFETIME="350") as base:
        lab["call"](base,"/v2/user",token=token)
        eventually(lambda: count()==0)
        lab["call"](base,"/v2/user",token=token)
    print("PASS zero idle retention, lifetime in milliseconds, active account reusable after disconnect")

    # This disposable PostgreSQL instance belongs only to this test. Simulate
    # a migrated role whose default namespace has no application tables.
    sql("CREATE SCHEMA other")
    sql("ALTER DATABASE lab SET search_path = other")
    assert sql("select current_schema()")=="other"
    assert sql("select to_regclass('users') IS NULL")=="t"
    try:
        cli()
        cli(command="doctor")
        cli(False,SCHEMA="other")
        with rust(MAXIDLECONNECTIONS="0") as base:
            profile_data=lab["call"](base,"/v2/user",token=token).json()
            assert profile_data["id"]==uid
            eventually(lambda: count()==0)
            lab["call"](base,"/v2/user",token=token)
        result=sp.run([BIN,"user","list","--email=database@example.test","--config",str(profile)],
            env={},timeout=10,capture_output=True)
        assert result.returncode==0
        assert int(json.loads(result.stdout)["id"])==uid
        assert sql("SELECT count(*) FROM information_schema.tables WHERE table_schema='other'")=="0"
    finally:
        sql("ALTER DATABASE lab RESET search_path")
    print("PASS web pool, fresh sockets, user CLI and doctor agree on public despite a different role default")

    # Move only this throwaway instance's schema and leave public empty. Verify
    # a startup-selected namespace can never silently land in another dataset.
    sql("ALTER SCHEMA public RENAME TO selected")
    sql("CREATE SCHEMA public")
    for option in ("options=-csearch_path%3Dselected", "options[search_path]=selected"):
        url=f"postgres://lab@{db}/lab?sslmode=verify-full&{option}"
        with rust(url=url) as base:
            assert lab["call"](base,"/v2/user",token=token).json()["id"]==uid
        result=sp.run([BIN,"user","list","--email=database@example.test","--config",str(profile)],
            env={"DATABASE_URL":url},timeout=10,capture_output=True)
        assert result.returncode==0
        assert int(json.loads(result.stdout)["id"])==uid
        for args in (["doctor"], ["migrate","status"], ["dump"], ["restore"], ["repair","file-mime-types","--dry-run"]):
            result=sp.run([BIN,*args,"--config",str(profile)],env={"DATABASE_URL":url},
                          timeout=10,capture_output=True,cwd=folder)
            assert result.returncode and b"requires the public schema" in result.stderr+result.stdout, args[0]
    assert sql("SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")=="0"
    print("PASS both explicit client namespaces serve selected data, public-only maintenance commands refused")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work:
        root=Path(work)
        mount=root/"client"
        mount.mkdir()
        with database(root,mount) as env:
            check(mount,*env)
