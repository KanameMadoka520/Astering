"""Imports are only exercised in a throwaway copy of the isolated .81 fixtures."""
import os
from pathlib import Path
import tempfile
import time
import json
from uuid import uuid4
from restore import database, dump, restore, verify_lab, new, old, drive, psql, out, ROOT
from roundtrip import clients


def exercise(db, files):
    def sql(statement):
        return out(*psql, db, '-c', statement).strip()

    def upload(user, path, data, config=None, status=200):
        form = {'config': json.dumps(config)} if config is not None else {}
        res = user.post(base + '/v2/migration/' + path, files={'import': ('data', data)}, data=form, timeout=12)
        assert res.status_code in ((status,) if isinstance(status, int) else status), (path, res.status_code, res.text[:220])
        if status == 200:
            return res.json()

    def poll(user, name, success=True):
        for _ in range(120):
            s = req('/migration/' + name + '/status', who=user)
            if s['id'] > 0 and not s['finished_at'].startswith('0001'):
                assert s['migrator_name'] == name and bool(s['error_kind']) != success, s
                print('finished', name, s['id'], s['error_kind'], flush=True)
                return s
            time.sleep(.15)
        raise AssertionError('timeout for ' + name)

    def csv(user, title):
        data = ('Title;Project;Done;Description;Priority;Labels;Due Date\r\n'
                + title + ';Lab;yes;"one;\ntwo";urgent;"qa, test";2026-03-26\r\n'
                + 'Other;Other Project;no;detail;low;;2026-06-02').encode()
        plan = upload(user, 'csv/detect', data)
        assert plan['delimiter'] == ';' and len(plan['preview_rows']) == 2, plan
        config = {k: plan[k] for k in ('delimiter', 'quote_char', 'date_format')}
        config['mapping'] = plan['suggested_mapping']
        result = upload(user, 'csv/preview', data, config)
        first = result['tasks'][0]
        assert result['total_rows'] == 2 and first['title'] == title and first['priority'] == 5 and first['done'], first
        assert first['labels'] == ['qa', 'test'] and first['description'] == 'one;\ntwo', first
        msg = upload(user, 'csv/migrate', data, config)
        assert msg['message'] == 'Migration was started successfully.'
        return poll(user, 'csv')['id']

    def task_id(title):
        return int(sql("SELECT id FROM tasks WHERE title='" + title + "' ORDER BY id DESC LIMIT 1"))

    def check(user, title):
        t = req('/tasks/' + str(task_id(title)), who=user)
        assert t['done'] and t['priority'] == 5 and {l['title'] for l in t['labels']} == {'qa','test'}
        assert t['due_date'].startswith('2026-03-26')
        req('/tasks/' + str(t['id']), who=editor, status=(403, 404))
        return t

    def export(user):
        password = {'password': os.environ['LAB_LOGIN']}
        req('/user/export/request', password, who=user)
        for _ in range(100):
            if req('/user/export', who=user):
                r = user.post(base + '/v2/user/export/download', json=password, timeout=10)
                assert r.status_code == 200
                return r.content
            time.sleep(.2)
        raise AssertionError('export timeout')

    def check_archive():
        tid = task_id('Portable task')
        assert tid != original
        nid = int(sql("SELECT id FROM aster_notes WHERE title='Portable article' ORDER BY id DESC LIMIT 1"))
        assert nid != note['id'] and req('/notes/'+str(nid), who=reader)['content'] == 'Keep body'
        assert sql(f"SELECT text FROM aster_note_segments WHERE note_id={nid}") == 'Portable text'
        req('/notes/'+str(nid), who=visitor, status=(403,404))
        fid = int(sql("SELECT id FROM saved_filters WHERE title='Portable filter' ORDER BY id DESC LIMIT 1"))
        req('/filters/'+str(fid), who=visitor, status=(403,404))
        assert [x['id'] for x in req('/projects/'+str(-fid-1)+'/tasks',who=reader)['items']] == [tid]
        url = '/tasks/' + str(tid)
        t = req(url, who=reader)
        assert t['description'] == 'Portable body' and len(t['attachments']) == 1
        a = t['attachments'][0]
        assert a['file']['id'] != previous_file
        assert 'Portable comment' in str(req(url+'/comments', who=reader))
        req(url, who=visitor, status=(403,404))
        response = reader.get(base + '/v2' + url + '/attachments/' + str(a['id']), timeout=10)
        assert response.status_code == 200 and response.content == drive['png']()

    with old(db,files) as base:
        req, owner, reader, editor, visitor = clients(base)
        names = req('/info')['available_migrators']
        assert req('/migration/csv/status', who=visitor)['id'] == 0
        first = csv(owner,'Legacy CSV')
        check(owner, 'Legacy CSV')
        project = req('/projects', {'title':'Portable'}, who=visitor, status=201)
        task = req('/projects/'+str(project['id'])+'/tasks', {'title':'Portable task','description':'Portable body'}, who=visitor, status=201)
        original = task['id']
        task_url = '/tasks/'+str(original)
        req(task_url+'/comments', {'comment':'Portable comment'}, who=visitor, status=201)
        r = visitor.post(base+'/v2'+task_url+'/attachments', files={'files':('export.png', drive['png'](),'image/png')}, timeout=10)
        assert r.status_code == 201
        previous_file = req(task_url,who=visitor)['attachments'][0]['file']['id']
        req('/filters', dict(title='Portable filter',filters=dict(filter='project_id = ' + str(project['id']))), who=visitor, status=201)
        note = req('/notes', dict(title='Portable article', content='Keep body'), who=visitor, status=201)
        req('/notes/'+str(note['id'])+'/segments', dict(client_id=str(uuid4()),start_ms=30,end_ms=970,text='Portable text'),who=visitor,status=201)
        archive = export(visitor)

    with new(db,files) as base:
        req, owner, reader, editor, visitor = clients(base)
        assert set(req('/info')['available_migrators']) == set(names)
        for name in names:
            assert req('/migration/'+name+'/status',who=reader)['id'] == 0
        assert req('/migration/csv/status')['id'] == first
        check(owner, 'Legacy CSV')
        latest = csv(owner, '新版 CSV')
        assert latest != first
        check(owner, '新版 CSV')
        assert req('/migration/csv/status', who=editor)['id'] == 0
        upload(editor,'csv/preview',b'A\nb\n',{'mapping':[{'column_index':-1,'attribute':'title'}]},400)
        upload(editor,'vikunja-file/migrate',b'no zip',status=400)
        upload(reader,'vikunja-file/migrate',archive)
        poll(reader,'vikunja-file')
        check_archive()
        print('checked .81 ZIP, attachment, comment, ownership',flush=True)
        for source, file, title in [('wekan','testdata_wekan_export.json','Sample Project Board'),
                                     ('ticktick','testdata_ticktick_export.csv','Project Alpha')]:
            data = (ROOT / 'compat/v81/pkg/modules/migration' / source / file).read_bytes()
            upload(editor,source+'/migrate',data)
            poll(editor,source)
            assert int(sql("SELECT count(*) FROM projects WHERE title='"+title+"'")) > 0
        # Simulate another worker's in-flight claim and an abandoned lease.
        uid = sql("SELECT id FROM users WHERE username='editor'")
        sql(f"INSERT INTO migration_status(user_id,active_user_id,started_at,migrator_name) VALUES({uid},{uid},now(),'planka')")
        simple = {'mapping':[{'column_index':0,'attribute':'title'}]}
        upload(editor,'csv/migrate',b'Title\nBlocked\n',simple,status=412)
        sql(f"UPDATE migration_status SET started_at=now()-interval '10 minutes' WHERE active_user_id={uid}")
        assert req('/migration/planka/status',who=editor)['error_kind'] == 'interrupted'
        upload(editor,'csv/migrate',b'Title\nRestarted\n',simple)
        poll(editor,'csv')
        assert task_id('Restarted') and sql("SELECT count(*) FROM tasks WHERE title='Blocked'") == '0'
        # Force failure inside the write transaction after the project has been created.
        sql("ALTER TABLE tasks ADD CONSTRAINT import_fault CHECK (title <> 'AbortThisImport') NOT VALID")
        before = sql('SELECT count(*) FROM projects')
        upload(editor,'csv/migrate',b'Title\nAbortThisImport\n',simple)
        poll(editor,'csv',False)
        assert before == sql('SELECT count(*) FROM projects')
        assert sql('SELECT count(*) FROM migration_status WHERE active_user_id IS NOT NULL') == '0'
        sql('ALTER TABLE tasks DROP CONSTRAINT import_fault')
    with old(db,files) as base:
        req, owner, reader, editor, visitor = clients(base)
        assert req('/migration/csv/status')['id'] == latest
        check(owner,'新版 CSV')
        check_archive()
        for name in ('ticktick','wekan'):
            poll(editor,name)
        print('import status and data .81 → Rust → .81 passed')


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path = Path(work)
        files = path/'files'
        files.mkdir()
        restore(db,path/'dump',dump('reference',path/'dump'))
        exercise(db,files)
