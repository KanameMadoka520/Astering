"""Related writes must reach task delta clients and the outbox exactly once.

Runs only on a temporary .81 snapshot. The outbox stays in capture-only
mode. No webhook delivery worker and no external destinations.
"""
from pathlib import Path
import os
import subprocess as sp
import tempfile
from restore import database, dump, restore, verify_lab, new, out, psql, ROOT
from roundtrip import clients


def exercise(db, files):
    def sql(body):
        return out(*psql, db, '-c', body).strip()

    migration = ROOT / 'server/migrations/0003_webhooks.up.sql'
    sp.run([*psql, db, '-1'], input=migration.read_bytes(), check=True)
    with new(db, files, hook_mode='capture') as base:
        req, owner, reader, editor, stranger = clients(base)
        uid = req('/user')['id']
        viewer = req('/user', who=reader)['id']
        task = req('/projects/9/tasks', dict(title='交接记录'), status=201)['id']
        assert isinstance(task, int) and isinstance(uid, int)
        path = f'/tasks/{task}'
        tags = path+'/labels'
        users = path+'/assignees'
        first, second = [req('/labels', dict(title=title), status=201)['id']
                         for title in ['沿岸', '灯塔']]
        table = 'astering_webhook_outbox'
        events = ['task.updated', 'project.updated', 'task.assignee.created', 'task.assignee.deleted',
                  'task.comment.created', 'task.comment.edited', 'task.comment.deleted']
        sql(f"""INSERT INTO webhooks(project_id,user_id,created_by_id,events,target_url,secret,created,updated)
            VALUES (9,0,{uid},to_json(ARRAY['{"','".join(events)}']),'https://127.0.0.1:1/lab',
                    'private-fixture',now(),now())""")

        def clocks():
            raw = sql(f"""SELECT extract(epoch from t.updated), extract(epoch from p.updated)
                FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id={task}""")
            return tuple(map(float, raw.split('|')))

        def expect(*names):
            pending = sql(f'SELECT event_name FROM {table} ORDER BY id').splitlines()
            assert pending == list(names), (names, pending)
            assert sql(f"""SELECT count(*) FROM {table} WHERE payload::text LIKE '%private-fixture%'
                OR payload#>>'{{data,doer,id}}' IS DISTINCT FROM '{uid}'
                OR project_id <> 9 OR (event_name LIKE 'task.%'
                AND payload#>>'{{data,task,id}}' IS DISTINCT FROM '{task}')""") == '0'
            sql(f'DELETE FROM {table}')

        def change(write, *events):
            before = clocks()
            write()
            after = clocks()
            assert all(y > x for x, y in zip(before, after, strict=True)), (before, after)
            expect(*events, 'task.updated')

        change(lambda: req(tags, dict(label_id=first), status=201))
        before = clocks()
        req(tags, dict(label_id=first), status=400)
        req(tags, dict(label_id=second), who=reader, status=403)
        assert clocks() == before
        expect()
        change(lambda: req(tags+'/bulk', dict(labels=[dict(id=second)]), 'PUT'))
        change(lambda: req(tags+'/'+str(second), method='DELETE', status=204))
        print('PASS tag update times, isolated hook, duplicate and denied writes')

        change(lambda: req(users, dict(user_id=viewer), status=201), 'task.assignee.created')
        req(users, dict(user_id=viewer), status=400)
        expect()
        change(lambda: req(users+'/'+str(viewer), method='DELETE', status=204), 'task.assignee.deleted')
        req(users+'/'+str(viewer), method='DELETE', status=204)
        expect()
        print('PASS assignment change, deletion and repeat removal')

        ann = '/projects/9/announcement'
        revision = req(ann)['revision']
        payload = dict(title='出航', content='做好记录', revision=revision)
        req(ann, payload, 'PUT')
        expect('project.updated')
        req(ann, payload, 'PUT', status=409)
        expect()
        route = path+'/comments'
        entry = req(route,dict(comment='值守'),status=201)
        route += '/'+str(entry['id'])
        expect('task.comment.created')
        req(route,dict(comment='确认'),'PUT')
        expect('task.comment.edited')
        req(route,method='DELETE',status=204)
        expect('task.comment.deleted')
        print('PASS announcement and comment lifecycle; stale edits did not enqueue events')


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path = Path(work)
        files = path/'files'
        files.mkdir()
        restore(db,path/'dump',dump('reference',path/'dump'))
        exercise(db,files)
