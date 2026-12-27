"""Owner-authorized, cross-version data archive and attachment roundtrip."""
from pathlib import Path
from uuid import uuid4
import io
import json
import os
import tempfile
import time
import zipfile
from restore import created, database, dump, restore, verify_lab, new, old, drive, psql, out
from roundtrip import clients


def legacy_comment(db, req, visitor, project_id, task_id):
    """Wait for .81's post-commit task and project update before uploading."""
    assert db in created
    assert all(type(key) is int and key > 0 for key in (project_id, task_id))

    def versions():
        # Both rows are updated by the same transaction. Their timestamps
        # can be identical to those from creation at second precision.
        sql = f"""SELECT t.xmin::text, p.xmin::text
                  FROM tasks t JOIN projects p ON p.id=t.project_id
                  WHERE t.id={task_id} AND p.id={project_id}"""
        task, project = out(*psql, db, '-c', sql).split('|')
        return int(task), int(project)

    before = versions()
    req(f'/tasks/{task_id}/comments', dict(comment='Attached'), who=visitor, status=201)
    # The listener locks task then project. The next upload takes those
    # locks in reverse order. Observe the commit without replaying either POST.
    deadline = time.monotonic() + 10
    while True:
        task, project = versions()
        if task == project and task not in before:
            return
        assert time.monotonic() < deadline, 'legacy comment timestamp listener did not commit'
        time.sleep(.05)


def exercise(db,files):
    path='/user/export'
    password={'password':os.environ['LAB_LOGIN']}

    def fresh(base,old_id):
        req,mapper,_,_,visitor=clients(base)
        uri=base+'/v2'+path
        if not old_id:
            assert req(path,who=visitor) is None
            note=req('/notes',dict(title='Private visitor record',content='Article'),who=visitor,status=201)
            segment={'client_id':str(uuid4()),'start_ms':33,'end_ms':888,'text':'hello 世界'}
            req('/notes/'+str(note['id'])+'/segments',segment,who=visitor,status=201)
            req('/notes',dict(title='Private owner record',content='SECRET_ARTICLE'),status=201)
            project=req('/projects',dict(title='Export test'),who=visitor,status=201)
            task=req('/projects/'+str(project['id'])+'/tasks',dict(title='Exported task'),who=visitor,status=201)
            legacy_comment(db, req, visitor, project['id'], task['id'])
            add=visitor.post(base+'/v2/tasks/'+str(task['id'])+'/attachments',
                files={'files':('export.png',drive['png'](),'image/png')},timeout=10)
            assert add.status_code==201, ('SDK-253', add.status_code)
        else:
            assert req(path,who=visitor)['id']==old_id
            assert visitor.post(uri+'/download',json=password,timeout=10).status_code==200
            assert visitor.post(uri+'/request',json={'password':'wrong'},timeout=10).status_code in (400,401,403,412)
            assert visitor.post(uri+'/download',json={'password':'wrong'},timeout=10).status_code in (400,401,403,412)
        assert req(path,who=mapper) is None
        assert mapper.post(uri+'/download',json=password,timeout=10).status_code==404
        req(path+'/request',password,who=visitor)
        sent=time.monotonic()
        while True:
            status=req(path,who=visitor)
            if status and status['id']!=old_id:break
            assert time.monotonic()-sent<18,'timeout publishing archive'
            time.sleep(.2)
        response=visitor.post(uri+'/download',json=password,timeout=10)
        assert response.status_code==200 and len(response.content)==status['size']
        with zipfile.ZipFile(io.BytesIO(response.content)) as z:
            assert z.testzip() is None
            assert not any(b'SECRET_ARTICLE' in z.read(n) for n in z.namelist())
            assert z.read('VERSION')
            data=json.loads(z.read('data.json'))
            p=next(x for x in data if x['title']=='Export test')
            assert len(p['views'])==4 and len(p['buckets'])==3 and len(p['positions'])==4
            assert len(p['tasks'])==1 and p['tasks'][0]['title']=='Exported task'
            t=p['tasks'][0]
            assert t['comments'][0]['comment']=='Attached'
            blob=t['attachments'][0]['file']
            assert z.read('files/'+str(blob['id']))==drive['png']()
            note=next(n for n in z.namelist() if n.endswith('/note.json'))
            assert json.loads(z.read(note))['content']=='Article'
            assert json.loads(z.read(note.replace('/note.json','/transcript.jsonl')))['text']=='hello 世界'
            assert len(json.loads(z.read('filters.json')))==1
        print('archive',status['id'],'bytes',len(response.content),'checked',flush=True)
        return status['id'],response.content
    with old(db,files) as base:
        old_id,_=fresh(base,None)
    with new(db,files) as base:
        new_id,content=fresh(base,old_id)
    with old(db,files) as base:
        req,mapper,_,_,visitor=clients(base)
        assert req(path,who=visitor)['id']==new_id and req(path,who=mapper) is None
        r=visitor.post(base+'/v2'+path+'/download',json=password,timeout=10)
        assert r.status_code==200 and r.content==content
    assert out(*psql,db,'-c',f'SELECT count(*) FROM files WHERE id={old_id}').strip()=='0'
    assert not (files/str(old_id)).exists()
    print('Export status, password, ownership, ZIP, notes, comments, positions, attachments, replacement and downgrade passed')


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path=Path(work)
        files=path/'files'
        files.mkdir()
        restore(db,path/'dump',dump('reference',path/'dump'))
        exercise(db,files)
