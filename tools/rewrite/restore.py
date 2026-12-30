"""Rehearse a fenced cutover on synthetic .81 records, then revert with newer writes.

Only accepts the local, internal test network. All PostgreSQL writes use new
databases. Each phase has a separate file tree. Nothing is bound to the web.
"""
from contextlib import contextmanager, ExitStack
from hashlib import sha256
from pathlib import Path
import os
import re
import runpy
import shutil
import socket
import subprocess as sp
import tempfile
import time
from uuid import uuid4

if not __debug__:
    raise SystemExit("Assertions required")
ROOT = Path(__file__).resolve().parents[2]
drive = runpy.run_path(str(ROOT / "server/crates/app/src/drive/interop.py"))
lab = drive["identity"]
compose = lab["COMPOSE"]
out = lab["output"]
pg = [*compose, "exec", "-T", "db"]
psql = [*pg, "psql", "-X", "-U", "lab", "-v", "ON_ERROR_STOP=1", "-qAt"]
tag = uuid4().hex[:12]
created = set()


def candidate_binary():
    """Keep the CLI and the server on the exact same lab build."""
    profile = os.environ.get("ASTERING_TEST_PROFILE", "debug")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", profile):
        raise ValueError("Invalid ASTERING_TEST_PROFILE directory name")
    return ROOT / "server/target" / profile / "astering"


def verify_lab():
    container = out(*compose, "ps", "-q", "db")
    assert container and out("docker", "network", "inspect", "-f", "{{.Internal}}", lab["NETWORK"]) == "true"
    assert out("docker", "inspect", "-f", '{{index .Config.Labels "com.docker.compose.project"}}',container) == "astering3-lab"
    assert lab["address"](container) == os.environ["LAB_PG"]
    assert out(*psql, "reference", "-c", "select current_database()") == "reference"
    assert int(out(*psql, "reference", "-c", "select count(*) from tasks")) >= 11000
    assert out(*psql, "reference", "-c", "select count(*) from files") == "0"


@contextmanager
def database(stage):
    db = f"rehearsal_{tag}_{stage}"
    assert re.fullmatch("rehearsal_[a-f0-9]{12}_[abc]", db)
    sp.run([*pg,"createdb","-U","lab",db],check=True)
    created.add(db)
    try:
        yield db
    finally:
        if db in created:
            sp.run([*pg,"dropdb","-U","lab",db],check=True)
            created.remove(db)


def dump(db,path):
    assert db in created or db == "reference"
    with path.open("xb") as f:
        sp.run([*pg,"pg_dump","-U","lab","-Fc",db],check=True,stdout=f)
    return sha256(path.read_bytes()).digest()


def restore(db,path,digest,*,analyze=True):
    assert db in created and sha256(path.read_bytes()).digest() == digest
    with path.open("rb") as f:
        sp.run([*pg,"pg_restore","-U","lab","--single-transaction","-d",db],check=True,stdin=f)
    if analyze:
        # Dumps lack the column distributions used by the task tree planner.
        # Only the dedicated before/after benchmark should omit this step.
        out(*psql, db, "-c", "ANALYZE")


def manifest(db,folder):
    assert db in created
    # Compare every row of each ordinary .81 table and every sequence state.
    relations=out(*psql,db,"-c","select relname,relkind from pg_class where relnamespace='public'::regnamespace and relkind in ('r','S') order by relname").splitlines()
    names=dict(row.split('|') for row in relations)
    assert len(names)>100 and all(re.fullmatch('[a-zA-Z0-9_]+',n) for n in names)
    hashes={}
    # Sequence log_cnt is PostgreSQL WAL bookkeeping. Only last_value and
    # is_called govern the next generated key and are exported by pg_dump.
    sql=""
    for n,kind in names.items():
        projection="json_build_array(last_value,is_called)" if kind=="S" else "row_to_json(x)"
        sql+=f"""SELECT '{n}',{projection}::text FROM public."{n}" x ORDER BY 2;\n"""
        hashes[n]=sha256()
    rows=sp.check_output([*psql,db],input=sql.encode())
    for line in rows.split(b'\n'):
        if line:
            table,payload=line.split(b'|',1)
            hashes[table.decode()].update(payload+b'\n')
    files={}
    for path in folder.rglob("*"):
        assert not path.is_symlink()
        if path.is_file():
            files[str(path.relative_to(folder))] = sha256(path.read_bytes()).hexdigest()
    return len(names),{k:v.digest() for k,v in hashes.items()},files


def transfer(db,folder,dest,tree,path):
    start=time.monotonic()
    before = manifest(db,folder)
    digest=dump(db,path)
    shutil.copytree(folder,tree)
    restore(dest,path,digest)
    after = manifest(dest,tree)
    assert before==after, [name for name in before[1] if before[1][name]!=after[1].get(name)]
    print(f"Restored {before[0]} tables/sequences and {len(before[2])} files, identical content. {path.stat().st_size} bytes, {time.monotonic()-start:.2f}s",flush=True)


def mapper_operator(db,operator):
    # No extra permissions by default. Only the known owner in this
    # process's disposable copy may be used for operator-only routes.
    assert db in created
    if not operator:
        return {}
    assert type(operator) is int and operator>0
    assert str(operator)==out(*psql,db,"-c","select id from users where username='mapper'")
    return {"ASTERING_SUPERADMIN_IDS":str(operator)}


def background_fixture():
    return {
        "ASTERING_BACKGROUNDS_ENABLED":"true",
        "ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_ENABLED":"true",
        "ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_ACCESSTOKEN":"lab-invalid",
        "ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_APPLICATIONID":"lab-invalid",
    }


@contextmanager
def old(db,files,*,operator=0,objects=None,background_probe=False):
    extra=mapper_operator(db,operator)
    if background_probe:
        assert db in created
        extra={**extra,**background_fixture()}
    options=[arg for k,v in extra.items() for arg in ("-e",k+"="+v)]
    for p in (files,*files.rglob("*")):
        os.chown(p,1000,1000)
    target,basepath="/rehearsal","/rehearsal"
    if objects:
        assert db in created and all(k.startswith("ASTERING_FILES_S3_") for k in objects)
        target,basepath="/app/astering/files","files"
        options.extend(["-e","ASTERING_FILES_TYPE=s3"])
        for key in objects:
            options.extend(["-e",key])
    container=sp.check_output([*compose,"run","--rm","--pull","never","--no-deps","-d",
                  "-v",str(files)+":"+target,"-e","ASTERING_FILES_BASEPATH="+basepath,
                  "-e","ASTERING_DATABASE_DATABASE="+db,*options,"baseline"],
                  text=True,env={**os.environ,**(objects or {})}).strip()
    try:
        base=f'http://{lab["address"](container)}:3456/api'
        lab["wait_for_service"](base)
        yield base
    finally:
        sp.run(["docker","stop","-t","10",container],check=True,stdout=sp.DEVNULL)


@contextmanager
def new(db,files,*,restricted=False,automation_clock=False,bark_queue=False,hook_mode=None,local_smtp=None,cloud_probe=False,account_preview=False,operator=0,enable_registration=False,web_root=None,objects=None,navigation_socket=None,background_probe=False,mail_settings_admin=False):
    assert db in created
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        listen=f"127.0.0.1:{sock.getsockname()[1]}"
    env={"DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
         "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],"ASTERING_SERVICE_INTERFACE":listen,
         "ASTERING_SERVICE_PUBLICURL":lab["ORIGIN"]+"/","ASTERING_FILES_BASEPATH":str(files)}
    if background_probe:
        assert db in created
        env.update(background_fixture())
    if restricted:
        from preview import feature_flags
        env.update(feature_flags(restricted))
    if objects:
        assert files.name=="files" and all(k.startswith("ASTERING_FILES_S3_") for k in objects)
        env.update(ASTERING_FILES_TYPE="s3",ASTERING_FILES_BASEPATH="files",**objects)
    if navigation_socket is not None:
        assert navigation_socket == files.parent/'run'/'recognize.sock'
        assert navigation_socket.resolve(strict=True) == navigation_socket and navigation_socket.is_socket()
        env.update(ASTERING_NAVIGATION_SOCKET=str(navigation_socket),ASTERING_SERVICE_PUBLICURL=f'http://{listen}/')
    if web_root is not None:
        web_root=web_root.resolve(strict=True)
        assert web_root == ROOT/'web/dist' or web_root.is_relative_to(Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True))
        assert (web_root/'.vite/manifest.json').is_file()
        env["ASTERING_WEB_ROOT"]=str(web_root)
    env.update(mapper_operator(db,operator))
    if mail_settings_admin:
        assert operator
        env["ASTERING_SETTINGS_ADMIN_IDS"] = str(operator)
    if local_smtp is not None:
        assert isinstance(local_smtp,int) and 1024 < local_smtp < 65536
        env.update(ASTERING_JOBS_MAIL="1",ASTERING_MAILER_ENABLED="true",
            ASTERING_MAILER_HOST="127.0.0.1",ASTERING_MAILER_PORT=str(local_smtp),
            ASTERING_MAILER_AUTHTYPE="none",ASTERING_MAILER_FROMEMAIL="sender@example.test")
    if enable_registration:
        env["ASTERING_SERVICE_ENABLEREGISTRATION"]="true"
    if account_preview:
        assert local_smtp is not None
        env.update(ASTERING_SERVICE_ENABLEREGISTRATION='true',ASTERING_WEB_ROOT=str(ROOT/'web/dist'),
                   ASTERING_SERVICE_PUBLICURL=f'http://{listen}/')
    if cloud_probe:
        # Noncredentials. Never redeem codes or invoke an upstream in tests.
        for provider in ("TODOIST","MICROSOFTTODO","TRELLO"):
            prefix="ASTERING_MIGRATION_"+provider+"_"
            env[prefix+"ENABLE"]="1"
            env[prefix+("KEY" if provider=="TRELLO" else "CLIENTID")]="client-fixture"
            env[prefix+"CLIENTSECRET"]="fixture-not-in-url"
    if automation_clock:
        env["ASTERING_JOBS_AUTOMATIONS"]="1"
    if hook_mode is not None:
        assert hook_mode in ("capture","worker")
        env["ASTERING_WEBHOOKS_CAPTURE"]="1"
        if hook_mode=="worker":
            env["ASTERING_JOBS_WEBHOOKS"]="1"
    if bark_queue:
        env["ASTERING_JOBS_BARK"]="1"
    binary=candidate_binary()
    app=sp.Popen([binary],env=env,stdout=sp.DEVNULL,cwd=files.parent if objects else None)
    try:
        base=f"http://{listen}/api"
        lab["wait_for_service"](base)
        assert app.poll() is None
        yield base
    finally:
        app.terminate()
        app.wait(timeout=10)


def session(base,username):
    data={"username":username,"password":os.environ["LAB_LOGIN"]}
    return drive["client"](base,lab["call"](base,"/v2/login",data=data).json()["token"])


def write(base,name):
    own=session(base,"mapper")
    entry=own("/projects",body={"title":name},code=201).json()
    task=own(f"/projects/{entry['id']}/tasks",body={"title":"交付 "+name},code=201).json()
    note=own("/notes",body={"title":"观测 "+name,"content":"# "+name},code=201).json()
    data={"client_id":str(uuid4()),"start_ms":25,"end_ms":930,"text":"文字 "+name}
    own(f"/notes/{note['id']}/segments",body=data,code=201)
    payload=drive["png"]()+name.encode()
    result=own(f"/tasks/{task['id']}/attachments",files={"files":(name+".png",payload)},code=201).json()
    attachment=result["success"][0]
    return (name,entry["id"],task["id"],note["id"],attachment["id"],attachment["file"]["id"],data,payload)


def check(base,records):
    own=session(base,"mapper")
    outsider=session(base,"visitor")
    for name,pid,tid,nid,aid,fid,data,payload in records:
        assert own(f"/projects/{pid}").json()["title"]==name
        assert own(f"/tasks/{tid}").json()["title"]=="交付 "+name
        assert own(f"/notes/{nid}").json()["content"]=="# "+name
        values=own(f"/notes/{nid}/segments").json()["items"]
        assert len(values)==1 and all(values[0][key]==value for key,value in data.items())
        link=f"/tasks/{tid}/attachments/{aid}"
        raw=f"/drive/files/{fid}/download"
        assert own(link).content==own(raw).content==payload
        for path in (f"/projects/{pid}",f"/tasks/{tid}",f"/notes/{nid}",link,raw):
            assert outsider(path,code=None).status_code in (403,404),path
    print(f"Verified {len(records)} private write sets and cross-account denials",flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory(prefix="astering3-restore-") as root, ExitStack() as stack:
        a,b,c=(stack.enter_context(database(k)) for k in "abc")
        work=Path(root)
        fa,fb,fc=[work/k for k in "abc"]
        fa.mkdir()
        original=work/"original.dump"
        restore(a,original,dump("reference",original))
        with old(a,fa) as base:
            previous=write(base,"before")
            check(base,[previous])
        transfer(a,fa,b,fb,work/"before.dump")
        with new(b,fb) as base:
            check(base,[previous])
            current=write(base,"after")
            check(base,[previous,current])
        # Return to .81 from the *post-write* state. Never overwrite new records with an old dump.
        transfer(b,fb,c,fc,work/"after.dump")
        with old(c,fc) as base:
            check(base,[previous,current])
            final=write(base,"returned")
            check(base,[previous,current,final])
    print("Forward and reverse restoration passed. Ephemeral resources removed.")


if __name__=="__main__":
    main()
