"""Private .81 schema clone. No session or record in public is modified."""
from pathlib import Path
import os
import runpy
import tempfile
import time

src=Path(__file__).resolve().parents[3]
mail=runpy.run_path(str(src/"notifications/mail/interop.py"))
retire=runpy.run_path(str(src/"retirement/interop.py"))
sql,drive,wait=[retire[k] for k in ("sql","drive","wait")]
migrations=src.parents[2]/"migrations"


def migrate(name,up=True):
    script=(migrations/(name+(".up" if up else ".down")+".sql")).read_text()
    sql("BEGIN;\n"+script+"\nCOMMIT;")


def cleanup(serve,user):
    sql(f"""INSERT INTO sessions(id,user_id,token_hash,last_active,created)
        SELECT 'stale-'||n,{user},'synthetic-'||n,now()-interval '10 years',now()-interval '10 years'
        FROM generate_series(1,1002) n;
        INSERT INTO aster_account_devices(id,expires) VALUES
            ('gone',now()-interval '1 hour'),('left',now()+interval '1 day');
        INSERT INTO aster_remembered_accounts(device_id,session_id) VALUES('gone','stale-1'),('left','stale-2');
        INSERT INTO user_tokens(user_id,token,kind,created) VALUES
            ({user},'stale-reset',1,now()-interval '2 days'),
            ({user},'stale-delete',3,now()-interval '2 days'),
            ({user},'stale-initial-registration',2,now()-interval '2 days'),
            ({user},'new-reset',1,now());
        INSERT INTO oauth_codes(user_id,code,expires_at,client_id,redirect_uri,code_challenge,code_challenge_method,created)
            VALUES({user},'stale-grant',now()-interval '2 hours','test','','','','now');""")
    for mode in ["hourly","0"]:
        with serve(ASTERING_JOBS_AUTH_MAINTENANCE=mode):
            assert sql("SELECT count(*) FROM sessions WHERE id LIKE 'stale-%'")=="1002"
    with serve(fail=True,ASTERING_JOBS_AUTH_MAINTENANCE="typo"):
        pass
    with serve(ASTERING_JOBS_AUTH_MAINTENANCE="1"),serve(ASTERING_JOBS_AUTH_MAINTENANCE="true"):
        wait("NOT EXISTS(SELECT FROM sessions WHERE id LIKE 'stale-%')")
        wait("NOT EXISTS(SELECT FROM aster_remembered_accounts WHERE session_id LIKE 'stale-%')")
        wait("NOT EXISTS(SELECT FROM oauth_codes WHERE code='stale-grant')")
    assert sql("SELECT count(*) FROM aster_account_devices WHERE id='left'")=="1"
    assert sql("SELECT count(*) FROM aster_account_devices WHERE id='gone'")=="0"
    assert sql("SELECT count(*) FROM user_tokens WHERE token IN ('stale-reset','stale-delete')")=="0"
    assert sql("SELECT count(*) FROM user_tokens WHERE token IN ('stale-initial-registration','new-reset')")=="2"
    print("ok • maintenance cadence, 1002 expired sessions, dead bindings, devices, reset/deletion proofs, initial registration preserved")


def check(serve,users,relay):
    opts={"ASTERING_JOBS_ACCOUNT_WARNINGS":"1","ASTERING_NOTIFICATION_MAIL_CAPTURE":"1"}
    cfg={"ASTERING_MAILER_ENABLED":"true","ASTERING_MAILER_HOST":"127.0.0.1",
         "ASTERING_MAILER_PORT":str(relay.server_address[1]),"ASTERING_MAILER_AUTHTYPE":"none",
         "ASTERING_MAILER_FROMEMAIL":"sender@example.test",**opts}
    deliver={**cfg,"ASTERING_JOBS_NOTIFICATION_MAIL":"1"}
    uid,d3,d2,d1,closed,blocked=[u[0] for u in users]
    with serve(fail=True,ASTERING_JOBS_ACCOUNT_WARNINGS="1"):
        pass
    migrate("0005_notification_mail")
    with serve(fail=True,**cfg):
        pass
    migrate("0006_account_warnings")
    sql(f"""UPDATE users SET deletion_scheduled_at=timezone('UTC',now())+interval '70 hours' WHERE id={d3};
        UPDATE users SET deletion_scheduled_at=timezone('UTC',now())+interval '28 hours' WHERE id={d2};
        UPDATE users SET deletion_scheduled_at=timezone('UTC',now())+interval '5 hours' WHERE id={d1};
        UPDATE users SET deletion_scheduled_at=timezone('UTC',now())-interval '10 seconds' WHERE id={closed};
        UPDATE users SET status=2 WHERE id={blocked};
        UPDATE users SET language='zh-CN',timezone='Asia/Shanghai' WHERE id={uid};
        INSERT INTO api_tokens(owner_id,title,permissions,token_sha256,token_salt,token_last_eight,created,expires_at)
          SELECT owner,name,'{{}}','private-digest-'||name,'private-salt','8letters',now(),
          timezone('UTC',now())+offset_hours*interval '1 hour'
          FROM (VALUES({uid},'day',6),({uid},'week',48),({uid},'expired',-100),
            ({uid},'old',28),({uid},'later',169),({uid},'removed',24),
            ({blocked},'disabled',6),({d3},'retiring',2)) data(owner,name,offset_hours);
        INSERT INTO notifications(name,notifiable_id,subject_id,notification,created)
          SELECT 'api_token.expiring.week',{uid},id,'{{"api_token":{{"title":"old"}}}}',now()
          FROM api_tokens WHERE title='old'""")
    with serve(**opts):
        time.sleep(.2)
        assert sql("SELECT count(*) FROM astering_account_warnings")=="0"
    print("ok • explicit switches and migration checks, disabled mail does not consume any notices")

    sql("ALTER TABLE notifications ADD CONSTRAINT lab_warn CHECK(name NOT LIKE 'api_token.%') NOT VALID")
    with serve(**cfg):
        wait("EXISTS(SELECT FROM astering_account_warnings WHERE kind='deletion.1')")
    assert sql("SELECT count(*) FROM astering_account_warnings WHERE subject_id>0")=="0"
    assert sql("SELECT count(*) FROM notifications WHERE name LIKE 'api_token.%'")=="1"
    sql("ALTER TABLE notifications DROP CONSTRAINT lab_warn")
    print("ok • forced token notification insert rolls back its durable receipt")

    with serve(**cfg),serve(**cfg):
        wait("4=(SELECT count(*) FROM astering_account_warnings WHERE subject_id>0)")
    assert sql("SELECT count(*) FROM astering_account_warnings WHERE subject_id=0")=="3"
    assert sql("SELECT count(DISTINCT kind) FROM astering_account_warnings WHERE subject_id=0")=="3"
    assert sql("SELECT count(*) FROM notifications WHERE name='api_token.expiring.day'")=="2"
    assert sql("SELECT count(*) FROM notifications WHERE name='api_token.expiring.week'")=="2"
    assert sql("SELECT count(*) FROM notifications WHERE name LIKE 'user.deletion%'")=="0"
    assert sql("SELECT count(*) FROM notifications WHERE notification::text ~ 'private-|8letters|token_sha256|token_hash'")=="0"
    assert sql("SELECT count(*) FROM users WHERE deletion_last_reminder_sent IS NOT NULL")=="3"
    assert relay.queue.empty()
    print("ok • concurrent hourly scans, old .81 inbox receipt, shortest threshold only, no credential material or countdown in inbox")

    sql(f"UPDATE users SET deletion_scheduled_at=NULL,deletion_last_reminder_sent=NULL WHERE id={d2}; DELETE FROM api_tokens WHERE title='removed'")
    with serve(**deliver),serve(**deliver):
        wait("NOT EXISTS(SELECT FROM astering_account_warnings WHERE finished_at IS NULL)")
    records=[relay.queue.get_nowait() for _ in range(4)]
    texts="\n".join(row[1] for row in records)
    assert relay.queue.empty()
    assert {row[0] for row in records}=={users[i][1]['username']+'@example.test' for i in [0,1,3]}
    assert '「day」' in texts and '「week」' in texts and 'Asia/Shanghai' in texts
    assert texts.count('/user/settings/deletion')==2 and texts.count('/user/settings/api-tokens')==2
    assert 'removed' not in texts and 'private-' not in texts and '8letters' not in texts
    print("ok • cancellation and revocation suppress queued mail, active recipients receive only the correct local deadline")

    sql("DELETE FROM notifications WHERE name LIKE 'api_token.%'")
    with serve(**deliver):
        time.sleep(.3)
    assert relay.queue.empty()
    assert sql("SELECT count(*) FROM notifications WHERE name LIKE 'api_token.%'")=="0"
    assert sql("SELECT count(*) FROM astering_account_warnings")=="7"
    print("ok • cleared inbox and restart cannot reproduce a notice or reset the .81 last countdown time")
    sql("DELETE FROM astering_account_warnings")
    migrate("0006_account_warnings",False)
    migrate("0005_notification_mail",False)


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as work,retire["isolated"](work) as service:
        with service() as base:
            users=[drive["acl"]["register"](base) for _ in range(3)]
        with service() as base:
            users.extend(drive["acl"]["register"](base) for _ in range(3))
        schema=retire["schema"]
        assert sql("SELECT current_schema()")==schema
        url=f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity?options=-csearch_path%3D{schema}"
        def serve(**extra):
            return mail["local"](work,DATABASE_URL=url,**extra)
        cleanup(serve,users[0][0])
        with mail["relay"](users) as smtp:
            check(serve,users,smtp)
    print("ok • isolated schema and additive warnings migrations removed")
