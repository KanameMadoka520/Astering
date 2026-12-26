"""Synthetic outbox, DST and rollback tests. No real mail or HTTP destination."""
from contextlib import contextmanager
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from queue import Queue
from socketserver import StreamRequestHandler, ThreadingTCPServer
from threading import Thread
import runpy
import subprocess
import tempfile
import time

src=Path(__file__).resolve().parents[2]
system=runpy.run_path(str(src/"system/interop.py"))
drive,sql,client,local=map(system.get,["drive","sql","client","local"])
migrations=src.parents[2]/"migrations"
names=["0001_reminders","0003_webhooks","0005_notification_mail"]
out="astering_notification_outbox"
hooks="astering_webhook_outbox"
receipts="astering_overdue_receipts"


class Relay(StreamRequestHandler):
    def handle(self):
        def answer(data):
            self.wfile.write(data+b"\r\n")
        self.request.settimeout(8)
        answer(b"220 loopback")
        recipient=None
        while line:=self.rfile.readline(2048):
            if line.startswith(b"EHLO"):
                if self.server.fail:
                    self.server.fail=False
                    return
                answer(b"250-localhost\r\n250 8BITMIME")
            elif line.startswith(b"MAIL FROM:<sender@example.test>"):
                answer(b"250 OK")
            elif line.startswith(b"RCPT TO:<") and line.strip().endswith(b"@example.test>"):
                recipient=line.split(b"<")[1].split(b">")[0].decode()
                assert recipient in self.server.allowed
                answer(b"250 OK")
            elif line==b"DATA\r\n":
                assert recipient
                answer(b"354 go")
                raw=bytearray()
                while item:=self.rfile.readline(4096):
                    if item==b".\r\n":
                        break
                    raw+=item
                    assert len(raw)<131072
                msg=BytesParser(policy=default).parsebytes(raw)
                assert msg['To'].addresses[0].addr_spec==recipient
                assert msg['From'].addresses[0].addr_spec=='sender@example.test'
                assert msg['Subject'].startswith('[Astering] ')
                self.server.queue.put((recipient,msg.get_body(preferencelist=('plain',)).get_content()))
                if self.server.drop:
                    self.server.drop=False
                    return
                answer(b"250 accepted")
            elif line==b"QUIT\r\n":
                answer(b"221 bye")
                return
            else:
                answer(b"550 unexpected")
                return


@contextmanager
def relay(users):
    with ThreadingTCPServer(("127.0.0.1",0),Relay) as server:
        server.allowed={user[1]["username"]+"@example.test" for user in users}
        server.queue=Queue()
        server.drop=server.fail=False
        thread=Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join(5)


def wait(query,value="t",timeout=10):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        result=sql(query)
        if result==value:
            return
        time.sleep(0.25)
    raise RuntimeError(f"Timeout waiting for {query} (expected {value}, got {result})")


def migration(action):
    parts=[(migrations/(name+"."+action+".sql")).read_text() for name in (names if action=="up" else names[::-1])]
    sql("BEGIN;\n"+"\n".join(parts)+"\nCOMMIT;")


def check(work,users,smtp):
    author,reader,blocked,changed=users
    uid,rid,bid,cid=[r[0] for r in users]
    address=reader[1]['username']+'@example.test'
    cfg={"ASTERING_MAILER_ENABLED":"true","ASTERING_MAILER_HOST":"127.0.0.1",
         "ASTERING_MAILER_PORT":str(smtp.server_address[1]),"ASTERING_MAILER_AUTHTYPE":"none",
         "ASTERING_MAILER_FROMEMAIL":"sender@example.test"}
    capture={"ASTERING_NOTIFICATION_MAIL_CAPTURE":"1"}
    send={**cfg,"ASTERING_JOBS_NOTIFICATION_MAIL":"1"}
    for table in (out,hooks):
        # Restrict only this transaction to the PostgreSQL built-in read role.
        # A comma-separated privilege list is an OR, not a complete preflight.
        assert sql(f"""BEGIN; SET LOCAL ROLE pg_read_all_data;
            SELECT has_table_privilege('{table}','SELECT,INSERT,UPDATE,DELETE'),
                bool_and(has_table_privilege('{table}',action))
            FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) action;
            ROLLBACK;""")=="t|f"
    sql("ALTER TABLE notifications DISABLE TRIGGER astering_mail")
    try:
        with local(work,fail=True,**capture):
            pass
    finally:
        sql("ALTER TABLE notifications ENABLE TRIGGER astering_mail")
    print("ok • read-only preflight rejects incomplete write privileges, disabled capture trigger blocks startup")
    with local(work,**cfg) as base:
        owner=client(base,author[2])
        project=owner("/projects",body={"title":"Parent"},code=201).json()["id"]
        for row in [reader,blocked,changed]:
            owner(f"/projects/{project}/users",body={"permission":1,"username":row[1]["username"]},code=201)
            client(base,row[2])(f"/subscriptions/project/{project}",method="POST",code=201)
        owner(f"/projects/{project}/tasks",body={"title":"Default-off"},code=201)
        assert sql(f"SELECT count(*) FROM {out}")=="0"
    with local(work,**capture) as base:
        owner=client(base,author[2])
        team=owner("/teams",body={"name":"Test team"},code=201).json()["id"]
        owner(f"/teams/{team}/members",body={"username":reader[1]["username"]},code=201)
        child=owner("/projects",body={"title":"Test child","parent_project_id":project},code=201).json()["id"]
        task=owner(f"/projects/{child}/tasks",body={"title":"Visible","description":"No raw text"},code=201).json()["id"]
        owner(f"/tasks/{task}/comments",body={"comment":"Do not relay content"},code=201)
        owner(f"/tasks/{task}/assignees",body={"user_id":rid},code=201)
        assert sql(f"SELECT count(*) FROM {out} WHERE user_id={rid}")=="5"
        assert smtp.queue.empty()
        owner(f"/projects/{project}/users/{blocked[1]['username']}",method="DELETE",code=204)
        sql(f"UPDATE users SET email='changed-{cid}@example.test' WHERE id={cid}")
    assert int(sql(f"SELECT count(*) FROM {out}"))>=7
    try:
        # Capture the expected SQL exception locally without logging the statement.
        subprocess.run([*drive['identity']['COMPOSE'],"exec","-T","db","psql","-X","-v","ON_ERROR_STOP=1",
            "-U","lab","-d","identity","-qAtc","BEGIN;\n"+(migrations/"0005_notification_mail.down.sql").read_text()+"\nCOMMIT;"],
            stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,check=True)
    except subprocess.CalledProcessError as error:
        assert b"Archive and reconcile" in error.stderr
    else:
        raise RuntimeError("Rollback must preserve pending dispatches")
    print("ok • capture requires an explicit writer, inherited project and team recipients, rollback guard")
    sql(f"UPDATE users SET language='zh-CN' WHERE id={rid}")
    with local(work,**send),local(work,**send):
        wait(f"SELECT count(*) FROM {out}","0")
    assert smtp.queue.qsize()==5,smtp.queue.qsize()
    messages=[smtp.queue.get_nowait() for _ in range(5)]
    assert {m[0] for m in messages}=={address}
    texts="\n".join(m[1] for m in messages)
    assert 'Test child' in texts and 'Test team' in texts and 'Visible' in texts and '通知偏好' in texts
    assert 'No raw text' not in texts and 'Do not relay content' not in texts
    print("ok • two dispatchers, one copy, Chinese body, unauthorised or changed mailbox suppressed")
    # Refuse the next greeting before DATA. Retry once, then lose the final ACK.
    with local(work,**capture) as base:
        owner=client(base,author[2])
        owner(f"/projects/{project}/users/{changed[1]['username']}",method="DELETE",code=204)
        owner(f"/projects/{child}/tasks",body={"title":"Transient failure"},code=201)
    smtp.fail=True
    with local(work,**send):
        wait(f"SELECT count(*) FROM {out} WHERE attempts=1 AND sending_at IS NULL","1")
        smtp.drop=True
        sql(f"UPDATE {out} SET available_at=now()")
        assert "Transient failure" in smtp.queue.get(timeout=8)[1]
    with local(work,**send):
        time.sleep(0.4)
    assert sql(f"SELECT count(*) FROM {out} WHERE attempts=2 AND sending_at IS NOT NULL")=="1"
    assert smtp.queue.empty()
    sql(f"DELETE FROM {out} WHERE attempts=2 AND sending_at IS NOT NULL")
    print("ok • pre-DATA retry, post-DATA ambiguous ACK held across restart without replay")

    # A real reminder alarm, in-app fanout for owner and reader. Only reader opts into email.
    sql(f"""UPDATE users SET email_reminders_enabled=id={rid},overdue_tasks_reminders_enabled=id={uid},
                timezone=CASE WHEN id={uid} THEN 'Pacific/Pago_Pago' ELSE 'Asia/Kathmandu' END
                WHERE id IN ({uid},{rid});
            UPDATE tasks SET due_date=timezone('UTC',now())-interval '2 days' WHERE id={task};
            INSERT INTO task_reminders(task_id,reminder,created)
                VALUES({task},timezone('UTC',now())-interval '10 seconds',now());
            UPDATE astering_reminder_state SET through_at=timezone('UTC',now())-interval '11 seconds';
            INSERT INTO webhooks(target_url,events,project_id,user_id,created_by_id,created,updated)
                VALUES('https://invalid.example.test','["task.overdue","tasks.overdue","task.reminder.fired"]',NULL,{uid},{uid},now(),now()),
                ('https://invalid.example.test','["task.overdue","tasks.overdue","task.reminder.fired"]',{project},NULL,{uid},now(),now())""")
    # Capture only our synthetic reminder. No webhook delivery process.
    flags={**capture,"ASTERING_JOBS_REMINDERS":"1","ASTERING_WEBHOOKS_CAPTURE":"1"}
    with local(work,**flags),local(work,**flags):
        wait(f"SELECT count(*) FROM {out} WHERE user_id={rid}","1")
    assert sql(f"SELECT count(*) FROM {out} WHERE user_id={uid}")=="0"
    assert sql(f"SELECT count(*) FROM notifications WHERE name='task.reminder' AND project_id={child}")=="2"
    assert sql(f"SELECT count(*) FROM {hooks} WHERE event_name='task.reminder.fired' AND project_id={child}")=="3"
    assert sql(f"SELECT count(*) FROM {out} WHERE user_id NOT IN ({uid},{rid})")=="0"
    with local(work,**send):
        wait(f"SELECT count(*) FROM {out}","0")
    recipient,text=smtp.queue.get_nowait()
    assert recipient==address and "Asia/Kathmandu" in text
    assert smtp.queue.empty()
    print("ok • one explicit reminder, two inbox events, one opted-in email, three directed hook captures")
    sql(f"""UPDATE users SET overdue_tasks_reminders_time=to_char(now() AT TIME ZONE timezone,'HH24:MI')
            WHERE id IN ({uid},{rid});
            UPDATE astering_overdue_state SET through_at=date_trunc('minute',timezone('UTC',now()))-interval '1 minute'""")
    daily={**capture,"ASTERING_JOBS_OVERDUE":"1","ASTERING_WEBHOOKS_CAPTURE":"1"}
    with local(work,**daily),local(work,**daily):
        wait(f"SELECT count(*) FROM {receipts} WHERE user_id IN ({uid},{rid}) AND processed","2")
    assert sql(f"SELECT count(*) FROM {out} WHERE user_id={uid}")=="1"
    assert sql(f"SELECT count(*) FROM {out} WHERE user_id={rid}")=="0"
    assert sql(f"SELECT count(*) FROM {hooks} WHERE event_name='task.overdue' AND project_id={child}")=="3"
    assert sql(f"SELECT count(*) FROM {hooks} WHERE event_name='tasks.overdue' AND project_id={child}")=="1"
    assert sql(f"SELECT count(*) FROM notifications WHERE name LIKE '%overdue%' AND project_id={child}")=="0"
    sql("UPDATE astering_overdue_state SET through_at=through_at-interval '3 minutes'")
    with local(work,**daily):
        wait("SELECT through_at>=date_trunc('minute',timezone('UTC',now()))-interval '1 minute' FROM astering_overdue_state")
    assert sql(f"SELECT count(*) FROM {out} WHERE user_id={uid}")=="1"
    assert sql(f"SELECT count(*) FROM {hooks} WHERE event_name='task.overdue' AND project_id={child}")=="3"
    print("ok • personal and project hooks, private aggregate, local calendar day dedup across workers, no extra inbox item")
    # Other synthetic lab users can independently hit 09:00. Do not send anyone else's queue.
    sql(f"DELETE FROM {out} WHERE user_id NOT IN ({uid},{rid})")
    with local(work,**send):
        wait(f"SELECT count(*) FROM {out}","0")
    recipient,text=smtp.queue.get_nowait()
    assert recipient==author[1]["username"]+"@example.test"
    assert "Pacific/Pago_Pago" in text and 'Visible' in text and f'/tasks/{task}' in text
    assert smtp.queue.empty()
    sql(f"UPDATE {receipts} SET processed=false WHERE user_id={uid}")
    with local(work,**daily):
        wait(f"SELECT count(*) FROM {out} WHERE user_id={uid}","1")
    sql(f"UPDATE tasks SET done=true WHERE id={task}; DELETE FROM {out} WHERE user_id<>{uid}")
    with local(work,**send):
        wait(f"SELECT count(*) FROM {out}","0")
    assert smtp.queue.empty()
    print("ok • completed task removed before delivery, nightly digest independent from explicit reminder")
    # Ensure synthetic past-due rows cannot contribute to subsequent test runs.
    sql(f"DELETE FROM webhooks WHERE created_by_id={uid}; DELETE FROM task_reminders WHERE task_id={task}")


if __name__=="__main__":
    with drive["identity"]["servers"]() as (_,base):
        accounts=[drive["acl"]["register"](base) for _ in range(4)]
    assert sql("SELECT current_database()")=="identity"
    for table in [out,hooks,"astering_reminder_state","astering_overdue_state",receipts]:
        assert sql(f"SELECT to_regclass('{table}') IS NULL")=="t"
    with tempfile.TemporaryDirectory() as work,relay(accounts) as smtp:
        with local(work,fail=True,ASTERING_NOTIFICATION_MAIL_CAPTURE="1"):
            pass
        print("ok • missing migration blocks worker startup, default service still available")
        migration("up")
        try:
            check(work,accounts,smtp)
        finally:
            sql(f"DELETE FROM {out}; DELETE FROM {hooks}; DELETE FROM {receipts}")
            migration("down")
    print("ok • isolated mail, webhook, and reminder migrations rolled back transactionally")
