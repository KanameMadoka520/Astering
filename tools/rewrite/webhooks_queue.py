"""Transactional webhook outbox and relay, synthetic disposable sidecar only."""
from pathlib import Path
import tempfile
import os
import subprocess as sp
import sys
import time
from restore import database, dump, restore, verify_lab, new, out, psql, ROOT
from roundtrip import clients


def exercise(db, files):
    def sql(body):
        return out(*psql, db, '-c', body).strip()

    def migrate(action):
        p = ROOT / ('server/migrations/0003_webhooks.'+action+'.sql')
        sp.run([*psql, db, '-1'], input=p.read_bytes(), check=True)

    migrate('up')
    tid, other = sql("SELECT id FROM tasks WHERE project_id=9 ORDER BY id LIMIT 2").splitlines()
    assert tid.isdigit() and other.isdigit()
    events = ['project.updated','project.shared.user','project.shared.team',
              'task.updated','task.deleted','task.created','task.assignee.created',
              'task.assignee.deleted','task.comment.created','task.comment.edited',
              'task.comment.deleted','task.relation.created','task.relation.deleted',
              'task.attachment.created','task.attachment.deleted','task.reminder.fired']
    project = '/projects/9/webhooks'
    target = 'https://127.0.0.1:1/lab'
    table = 'astering_webhook_outbox'
    count = lambda: int(sql('SELECT count(*) FROM '+table))
    sql(f"""INSERT INTO webhooks(project_id,user_id,created_by_id,events,target_url,secret,created,updated)
        VALUES (9,0,4,to_json(ARRAY['{"','".join(events)}']),'{target}','private-fixture',now(),now()),
               (0,4,4,'["task.reminder.fired"]','{target}','private-fixture',now(),now())""")
    # The migration itself must not authorize old binaries to emit new messages.
    sql(f"UPDATE tasks SET updated=now() WHERE id={tid}")
    assert count()==0
    prefix="BEGIN; SET LOCAL astering.capture_hooks='on'; SET LOCAL astering.actor_id='4';"
    body=f"""
        UPDATE tasks SET title='First relay' WHERE id={tid};
        INSERT INTO task_comments(task_id,author_id,comment,created,updated)
            VALUES ({tid},4,'comment',now(),now());
        UPDATE task_comments SET comment='edited' WHERE task_id={tid};
        DELETE FROM task_comments WHERE task_id={tid};
        INSERT INTO task_assignees(task_id,user_id,created) VALUES ({tid},4,now());
        DELETE FROM task_assignees WHERE task_id={tid} AND user_id=4;
        INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
            VALUES ({tid},{other},'related',4,now());
        DELETE FROM task_relations WHERE task_id={tid} AND relation_kind='related' AND other_task_id={other};
        INSERT INTO task_attachments(task_id,file_id,created_by_id,created) VALUES({tid},991,4,now());
        DELETE FROM task_attachments WHERE task_id={tid} AND file_id=991;
        UPDATE projects SET title='Project relay' WHERE id=9;
        INSERT INTO notifications(notifiable_id,project_id,name,notification,created)
            VALUES(4,9,'task.reminder','{{"task":{{"id":{tid}}},"reminder_key":"reminder:41"}}',now());
    """
    sql(prefix+body+'ROLLBACK;')
    assert count()==0
    sql(prefix+body+'COMMIT;')
    got = sql(f"SELECT event_name FROM {table} ORDER BY id").splitlines()
    assert set(events)-set(got)=={'project.shared.team','project.shared.user','task.created','task.deleted'},got
    assert got.count('task.reminder.fired')==2
    assert sql(f"""SELECT count(*) FROM {table} WHERE payload::text LIKE '%private-fixture%'
        OR payload::text LIKE '%127.0.0.1%' OR payload::text LIKE '%password%'""")=='0'
    assert sql(f"""SELECT payload#>>'{{data,doer,id}}' FROM {table} WHERE event_name='task.updated'""")=='4'
    print('capture on/off, rollback, event routing, actor attribution, secret exclusion passed')
    if '--sql-only' not in sys.argv:
        with new(db,files,hook_mode='capture') as base:
            req, *_ = clients(base)
            row = req(project)['items'][0]
            assert target==row['target_url']
            req('/projects/9/tasks',dict(title='Relay from Rust'),status=201)
            assert sql(f"SELECT payload#>>'{{data,doer,id}}' FROM {table} WHERE event_name='task.created' LIMIT 1")=='4'
            req(project+'/'+str(row['id']), {'target_url':target,'events':['task.created']}, 'PUT')
        with new(db,files,hook_mode='worker') as base:
            # Receiver is a disallowed loopback address. Nothing can be sent.
            until = time.monotonic()+15
            while time.monotonic()<until and count():
                time.sleep(.2)
            assert count()==0
            req,*_ = clients(base)
            req('/projects/9/tasks',dict(title='Relay cancellation'),status=201)
            req(project+'/'+str(row['id']), method='DELETE',status=204)
            assert count()==0
        print('.81-compatible capture, edit, non-public rejection, worker and cancellation passed')
    sql('DELETE FROM webhooks')
    assert count()==0
    migrate('down')
    assert sql("SELECT to_regclass('astering_webhook_outbox') IS NULL")=='t'


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path = Path(work)
        files = path/'files'
        files.mkdir()
        restore(db,path/'dump',dump('reference',path/'dump'))
        exercise(db,files)
