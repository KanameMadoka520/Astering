"""Fresh .81 DB: provisioning defaults, non-disclosure and previous settings."""
from contextlib import contextmanager
import os
from pathlib import Path
import secrets
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
from config_http import legacy, BIN
from restore import database, created, verify_lab, lab, drive, psql, out


def enroll(base, username, language=""):
    password=secrets.token_urlsafe(27)
    public=drive["client"](base,None)
    login={"username":username,"password":password}
    uid=public("/register",code=201,body={**login,"email":username+"@example.test","language":language}).json()["id"]
    token=public("/login",body=login).json()["token"]
    return int(uid),token,drive["client"](base,token)


def check(db,folder):
    assert db in created
    fields="""avatar_provider,avatar_file_id,email_reminders_enabled,discoverable_by_name,
        discoverable_by_email,overdue_tasks_reminders_enabled,overdue_tasks_reminders_time,
        week_start,language,timezone"""
    def sql(statement):
        assert db in created
        return out(*psql,db,"-c",statement)
    def row(uid):
        return sql(f"SELECT {fields} FROM users WHERE id={int(uid)}")

    file=folder/"site.yml"
    secrets_dir=folder/"private"
    files=secrets_dir/"uploads"
    files.mkdir(parents=True)
    (secrets_dir/"signing").write_text(secrets.token_urlsafe(52))
    (secrets_dir/"pgpass").write_text(os.environ["LAB_PASSWORD"])
    file.write_text(f"""service:
  rootpath: private
  secret: {{file: signing}}
  publicurl: {lab["ORIGIN"]}/
  interface: ":3456"
  enableregistration: true
  timezone: America/Chicago
database:
  type: postgres
  host: db
  user: lab
  password: {{file: pgpass}}
  database: {db}
  sslmode: disable
files:
  type: local
  basepath: uploads
mailer:
  enabled: false
defaultsettings:
  avatar_provider: marble
  avatar_file_id: 0
  email_reminders_enabled: true
  discoverable_by_name: true
  discoverable_by_email: true
  overdue_tasks_reminders_enabled: false
  overdue_tasks_reminders_time: "07:46"
  default_project_id: 0
  week_start: 2
  language: zh-CN
  timezone: Pacific/Auckland
""")
    env={"ASTERING_DATABASE_HOST":os.environ["LAB_PG"]+":5432"}
    def cli(*args,extra=None,stdin=None,fail=False):
        result=sp.run([BIN,"--config",str(file),*args],env={**env,**(extra or {})},text=True,
            input=stdin,capture_output=True,timeout=20)
        assert bool(result.returncode)==fail, (args[0],result.returncode)

    @contextmanager
    def rust(**names):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            listen="127.0.0.1:"+str(sock.getsockname()[1])
        values={"ASTERING_DEFAULTSETTINGS_"+key:value for key,value in names.items()}
        proc=sp.Popen([BIN,"--config",str(file),"web"],env={**env,**values,"ASTERING_SERVICE_INTERFACE":listen},
            stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        try:
            base=f"http://{listen}/api"
            lab["wait_for_service"](base)
            assert proc.poll() is None
            yield base
        finally:
            proc.terminate()
            proc.wait(timeout=12)

    expected="marble|0|t|t|t|f|07:46|2|zh-CN|Pacific/Auckland"
    expected_bot="marble|0|f|f|f|f|07:46|2|zh-CN|Pacific/Auckland"
    with legacy(db,folder) as go:
        old,token,person=enroll(go,"alpha")
        first=person("/user/settings/general").json()
        oldbot=person("/user/bots",body={"username":"bot-before"},code=201).json()["id"]
        assert row(old)==expected
        assert row(oldbot)==expected_bot
        foreign=first["default_project_id"]
        assert foreign>0
    print("PASS .81 user and non-discoverable bot defaults, private Inbox")
    with rust() as base:
        assert drive["client"](base,token)("/user").json()["id"]==old
        uid,user_token,new=enroll(base,"bravo")
        bot=new("/user/bots",body={"username":"bot-after"},code=201).json()["id"]
        assert row(uid)==expected
        assert row(bot)==expected_bot
        assert sql(f"SELECT count(*) FROM users WHERE id IN({oldbot},{bot}) AND COALESCE(default_project_id,0)=0 AND COALESCE(bot_owner_id,0)>0")=="2"
        custom,_,_=enroll(base,"charlie","en")
        assert row(custom)==expected.replace("zh-CN","en")
        private=new("/drive/files",files={"file":("private.png",drive["png"]())}).json()["file_id"]
        new("/user/settings/avatar",method="PUT",files={"avatar":("avatar.png",drive["png"]())})
        avatar=int(sql(f"SELECT avatar_file_id FROM users WHERE id={uid}"))
        assert private!=avatar
    cli("user","create","-u","delta","-e","delta@example.test","--password-stdin",stdin=secrets.token_urlsafe(27)+"\n")
    assert row(sql("SELECT id FROM users WHERE username='delta'"))==expected
    print("PASS local SID and operator enrollment, explicit language takes precedence, bot restrictions preserved")
    with rust(DEFAULT_PROJECT_ID=str(foreign),AVATAR_PROVIDER="upload",AVATAR_FILE_ID=str(private),TIMEZONE="Bad/Zone") as base:
        reader,_,user=enroll(base,"echo")
        assert row(reader)==expected.replace("marble","upload").replace("Pacific/Auckland","America/Chicago")
        assert sql(f"SELECT count(*) FROM users u JOIN projects p ON p.id=u.default_project_id WHERE u.id={reader} AND p.owner_id=u.id AND p.title='Inbox'")=="1"
        assert foreign!=user("/user/settings/general").json()["default_project_id"]
        assert user("/projects/"+str(foreign),code=None).status_code in (403,404)
        assert user("/drive/files/"+str(private)+"/download",code=None).status_code in (403,404)
    with rust(AVATAR_PROVIDER="upload",AVATAR_FILE_ID=str(avatar),DISCOVERABLE_BY_EMAIL="false") as base:
        reader,_,user=enroll(base,"foxtrot")
        assert sql(f"SELECT avatar_file_id FROM users WHERE id={reader}")==str(avatar)
        assert not user("/user/settings/general").json()["discoverable_by_email"]
        assert row(old)==expected
        assert user("/drive/files/"+str(avatar)+"/download",code=None).status_code in (403,404)
    print("PASS invalid timezone fallback, no foreign project or private Drive escalation, existing avatar only")
    with legacy(db,folder) as go:
        assert drive["client"](go,user_token)("/user").json()["id"]==uid
        assert row(reader).endswith("07:46|2|zh-CN|Pacific/Auckland")
    print("PASS prior server accepts new identities without reapplying defaults")
    for key,bad in [("WEEK_START","7"),("AVATAR_FILE_ID","-2"),("DEFAULT_PROJECT_ID","-3"),
                    ("DISCOVERABLE_BY_EMAIL","none"),("OVERDUE_TASKS_REMINDERS_TIME","24:60"),
                    ("LANGUAGE","unsupported"),("AVATAR_PROVIDER","external-url")]:
        cli("doctor",extra={"ASTERING_DEFAULTSETTINGS_"+key:bad},fail=True)
    print("PASS seven rejected configurations")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db,TemporaryDirectory() as work:
        check(db,Path(work))
