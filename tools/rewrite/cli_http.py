"""Local CLI parity. The only test mail relay is bound to the loopback interface."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import pty
from queue import Queue
from secrets import token_urlsafe
import select
import signal
import socket
from socketserver import ThreadingTCPServer
import subprocess as sp
import termios
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep

from mail_http import Relay
from restore import database, verify_lab, compose, psql, out, ROOT, manifest, new, lab

BIN = ROOT / "server/target" / os.environ.get("ASTERING_TEST_PROFILE","debug") / "astering"


@contextmanager
def local_relay():
    with ThreadingTCPServer(("127.0.0.1",0),Relay) as smtp:
        smtp.queue=Queue()
        thread=Thread(target=smtp.serve_forever,daemon=True)
        thread.start()
        try:
            yield {
                "ASTERING_MAILER_ENABLED":"true", "ASTERING_MAILER_HOST":"127.0.0.1",
                "ASTERING_MAILER_PORT":str(smtp.server_address[1]), "ASTERING_MAILER_AUTHTYPE":"none",
                "ASTERING_MAILER_FROMEMAIL":"sender@example.test", "ASTERING_JOBS_MAIL":"1"
            },smtp.queue
        finally:
            smtp.shutdown()
            thread.join(timeout=3)


def terminal(env, args, expected):
    # Only exchange freshly generated fixture input over the private pty.
    pid, fd=pty.fork()
    if pid==0:
        os.execve(BIN,[str(BIN),*args],env)
    secret=token_urlsafe(27).encode()
    sent=False
    try:
        log=bytearray()
        start=monotonic()
        while monotonic()-start<20:
            if select.select([fd],[],[],0.1)[0]:
                try:
                    block=os.read(fd,512)
                except OSError:
                    break
                if not block:
                    break
                log+=block
                if log.endswith((b"Enter password: ", b"Confirm password: ")):
                    deadline=monotonic()+1
                    while termios.tcgetattr(fd)[3]&termios.ECHO and monotonic()<deadline:
                        sleep(.005)
                    assert not termios.tcgetattr(fd)[3]&termios.ECHO
                    sent=log.endswith(b"Confirm password: ")
                    os.write(fd,(secret if not sent or expected else token_urlsafe(25).encode())+b"\n")
        else:
            os.kill(pid,signal.SIGKILL)
            raise RuntimeError("terminal interaction timed out")
    finally:
        os.close(fd)
        _, code=os.waitpid(pid,0)
    assert sent and (code==0)==expected
    assert secret not in log


def run(db,folder):
    address=f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}"
    env={"DATABASE_URL":address, "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
         "ASTERING_SERVICE_PUBLICURL":"http://127.0.0.1:13456/", "ASTERING_FILES_BASEPATH":str(folder),
         "ASTERING_SERVICE_BCRYPTROUNDS":"4"}
    secret=token_urlsafe(31)

    def cli(*args, fail=False, extra=None, password=None):
        proc=sp.run([BIN,*args],text=True,input=password,capture_output=True,env={**env,**(extra or {})},timeout=30)
        assert not any(v in proc.stdout+proc.stderr for v in (address,os.environ["LAB_SECRET"],secret))
        assert (proc.returncode!=0)==fail,(args[0],proc.returncode)
        return proc.stdout

    def legacy(*args):
        cmd=[*compose,"run","--rm","--pull","never","--no-deps","-T","-e","ASTERING_DATABASE_DATABASE="+db,"-e","ASTERING_FILES_BASEPATH=/tmp","baseline"]
        old=sp.run([*cmd,*args],stdout=sp.PIPE,stderr=sp.STDOUT,timeout=40)
        assert old.returncode==0,(args[0], old.returncode)
        return old.stdout

    def query(statement):
        return out(*psql,db,"-c",statement).strip()

    for name in ["doctor","healthcheck","testmail","user","dump","restore","repair","migrate","version","web"]:
        assert name.encode() in legacy(name,"--help")
    assert b"Astering" in legacy("version")
    assert "Astering 3." in cli("version")
    assert "testmail" in cli("--help")
    print("PASS .81 command catalog, version and local help")
    cli("doctor",fail=True)
    assert query("SELECT to_regclass('public.migration') IS NULL")=="t"
    assert "healthy" in cli("healthcheck")
    cli("migrate","init")
    listed=cli("migrate","list")
    assert "base=.81" in listed and "20190324205606\tapplied" in listed
    assert "0007_totp_replay\tapplied" in listed
    assert "0008_cleanup_receipts\tapplied" in listed
    assert "0009_note_creations\tapplied" in listed
    assert "0010_compass_creations\tapplied" in listed
    assert "0011_project_access\tapplied" in listed
    assert "0012_task_creations\tapplied" in listed
    assert "0013_compass_audience\tapplied" in listed
    assert "0014_wellness\tapplied" in listed
    assert "0015_wellness_rest\tapplied" in listed
    assert "0016_shared_writing\tapplied" in listed
    assert "0017_wellness_gallery\tapplied" in listed
    assert "0018_drive_library\tapplied" in listed
    assert "0019_wellness_drive\tapplied" in listed
    assert "base=.81 revisions=19/19 action=status" in cli("migrate", "status")
    assert query("""SELECT string_agg(attname::text, ',' ORDER BY attname) FROM pg_attribute
        WHERE attrelid='astering_wellness_photos'::regclass AND attnum>0 AND NOT attisdropped""") == (
            "content_sha256,entry_id,file_id,photo_id,position"
        )
    assert "healthy" in cli("healthcheck")
    assert b"API server is healthy" in legacy("healthcheck")
    assert b"All checks passed" in legacy("doctor")
    baseline=manifest(db,folder)
    assert "base=.81 revisions=19/19 action=up" in cli("migrate", "up")
    assert manifest(db,folder)==baseline
    assert "All checks passed" in cli("doctor")
    invalid={"DATABASE_URL":"postgres://lab@127.0.0.1:0/noserver"}
    start=monotonic()
    cli("healthcheck",fail=True,extra=invalid)
    assert monotonic()-start<4
    cli("doctor",fail=True,extra=invalid)
    cli("doctor",fail=True,extra={"ASTERING_AUTH_LDAP_ENABLED":"true"})
    cli("doctor",fail=True,extra={"ASTERING_REDIS_ENABLED":"true"})
    cli("doctor",fail=True,extra={"ASTERING_FILES_TYPE":"s3"})
    cli("doctor",fail=True,extra={"ASTERING_SERVICE_TIMEZONE":"Wrong/Zone"})
    link=folder/"loop"
    link.symlink_to(folder)
    cli("doctor",fail=True,extra={"ASTERING_FILES_BASEPATH":str(link)})
    link.unlink()
    assert manifest(db,folder)==baseline
    print("PASS both CLI doctor and healthcheck, no hidden migration, no file residue or row changes")
    mail=folder/".tcymc-smtp.enc"
    mail.write_bytes(os.urandom(96))
    cli("doctor",fail=True)
    cli("testmail","guest@example.test",fail=True)
    mail.unlink()
    cli("testmail","guest@example.test",fail=True)
    with local_relay() as (config,messages):
        assert "network not probed" in cli("doctor",extra=config)
        assert "TCP connection accepted" in cli("doctor","--probe-services",extra=config)
        assert "No message sent" in cli("testmail","--check",extra=config)
        assert messages.empty()
        cli("testmail","guest@example.test\nBcc: other@example.test",fail=True,extra=config)
        cli("testmail","guest@example.test","extra",fail=True,extra=config)
        cli("testmail","blocked@example.test",fail=True,extra=config)
        assert messages.empty()
        assert "successfully sent" in cli("testmail","guest@example.test",extra={**config,**invalid})
        sample=messages.get(timeout=3)
        assert "Test from Astering" in sample["subject"]
        assert "guest@example.test" in sample["to"] and "sender@example.test" in sample["from"]
        assert env["ASTERING_SERVICE_PUBLICURL"] in sample.get_body().get_content()
        assert messages.empty() and manifest(db,folder)==baseline
        print("PASS loopback SMTP explicit send, relay refusal, header rejection and corrupted settings fail closed")
        create=("user","create","--username=fixture","-e","guest@example.test")
        terminal(env,create,False)
        assert query("SELECT count(*) FROM users")=="0"
        terminal(env,create,True)
        user=json.loads(cli("user","list","--email=guest@example.test"))
        user_id=str(user["id"])
        assert b"fixture" in legacy("user","list","-e","guest@example.test")
        cli("user","update","--username","observer",user_id)
        cli("user","change-status","--disable","observer")
        cli("user","change-status","-e","observer")
        cli("user","change-status","--disable=false","observer",fail=True)
        cli("user","reset-password","observer","-d","--password-stdin",password=secret+"\n")
        cli("user","set-admin","observer","--admin",fail=True,extra={"ASTERING_MODULES":"none"})
        cli("user","delete","--now","observer",fail=True)
        assert query("SELECT count(*) FROM users WHERE status=0 AND NOT is_admin")=="1"
        print("PASS masked password and mismatch, username and numeric selectors, administration disabled, missing confirmation refused")
        cli("user","reset-password","observer",extra=config)
        assert "reset" in str(messages.get(timeout=3)["Subject"]).lower()
        cli("user","delete","--confirm","observer",extra=config)
        assert "accountDeletionConfirm" in messages.get(timeout=3).get_body().get_content()
        assert messages.empty() and query("SELECT count(*) FROM users")=="1"
        print("PASS reset and deletion confirmation mail drained before CLI exit")
        # No LDAP connection and no web sweeper should start for local maintenance.
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            sock.listen()
            sock.setblocking(False)
            directory={"ASTERING_AUTH_LDAP_ENABLED":"true","ASTERING_AUTH_LDAP_HOST":"127.0.0.1",
                       "ASTERING_AUTH_LDAP_PORT":str(sock.getsockname()[1]),"ASTERING_AUTH_LDAP_BASEDN":"dc=example",
                       "ASTERING_AUTH_LDAP_USERFILTER":"(uid=%s)","ASTERING_JOBS_AUTH_MAINTENANCE":"1"}
            assert json.loads(cli("user","list",extra=directory))["username"]=="observer"
            assert not select.select([sock],[],[],0.2)[0]
        cli("user","delete","--now","observer","-c")
        assert query("SELECT count(*) FROM users")=="0"
        cli("user","list","-e","guest@example.test",fail=True)
        print("PASS local operator works offline, immediate deletion via locked username")
        # A local user is still subject to the site's email confirmation policy.
        configured = {**config, "ASTERING_DEFAULTSETTINGS_LANGUAGE": "de-DE"}
        account = ("user", "create", "-u", "pending", "-e", "reader-next@example.test", "--password-stdin")
        cli(*account, "-a", "not-a-provider", extra=configured, password=secret+"\n", fail=True)
        assert query("SELECT count(*) FROM users") == "0" and messages.empty()
        cli(*account, extra=configured, password=secret+"\n")
        assert query("SELECT language,status,is_admin FROM users WHERE username='pending'") == "de-DE|1|f"
        delivered = messages.get(timeout=3)
        assert "reader-next@example.test" in delivered["to"]
        proof = delivered.get_body().get_content().split("#userEmailConfirm=")[1].split()[0]
        assert messages.empty()
        with new(db, folder, local_smtp=int(config["ASTERING_MAILER_PORT"])) as origin:
            lab["call"](origin, "/v2/user/confirm", data={"token": proof})
            assert query("SELECT status FROM users WHERE username='pending'") == "0"
            lab["call"](origin, "/v2/login", data={"username":"pending","password":secret})
        cli("user","create","-u","explicit","-e","explicit@example.test","--language","fr-FR",
            "--password-stdin", password=secret+"\n", extra={"ASTERING_DEFAULTSETTINGS_LANGUAGE":"de-DE"})
        assert query("SELECT language,status FROM users WHERE username='explicit'") == "fr-FR|0"
        assert messages.empty()
        print("PASS inherited or explicit language, rollback without mail, confirmation after commit, activation and login")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory(dir=Path(os.environ["ASTERING_LAB_DIR"]) / "drive361") as work:
        run(db,Path(work))
