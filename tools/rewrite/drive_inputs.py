"""Drive v2 request boundaries against both implementations and a disposable DB."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os

from media_lifecycle import NAME, PNG
from restore import database, dump, restore, new, old, verify_lab
from roundtrip import clients
from traffic_http import sql


def snapshot(db, fid, task, project):
    return sql(db, f"""
    SELECT f.xmin,d.xmin,t.xmin,p.xmin,
           (SELECT count(*) FROM task_attachments WHERE file_id={fid})
    FROM files f,drive_files d,tasks t,projects p
    WHERE f.id={fid} AND d.file_id=f.id AND t.id={task} AND p.id={project}""")


def exercise(base, db, rust):
    request, owner, other, *_ = clients(base)
    project = request('/projects', {'title':'档案库'}, status=201)['id']
    task = request(f'/projects/{project}/tasks', {'title':'低温测试'}, status=201)['id']
    root = base+'/v2/drive/files'
    for field in ('page','file_id','images','pinned','trash'):
        positives = ('','1','2') if field in ('page','file_id') else ('','1','0','True','false','T','F')
        negatives = ('0','-1','abc') if field in ('page','file_id') else ('yes','2','no')
        for raw in positives+negatives:
            r = owner.get(root, params={field:raw}, timeout=10)
            assert r.status_code == (200 if raw in positives else 422), (field,raw,r.status_code)
    for field,limit in [('category',120),('search',255)]:
        for query,code in [('大'*limit,200),('大'*(limit+1),422),('bad\0value',422 if rust else 500)]:
            r = owner.get(root, params={field:query}, timeout=10)
            assert r.status_code == code, (field,len(query),r.status_code)
    print('PASS pagination, boolean spellings, invalid filters, Unicode and zero bytes',flush=True)
    for action, method, fields in [
        ('/attach','POST',dict(task_id=task)),
        ('/cover','POST',dict(project_id=project)),
        ('','PATCH',dict(action='edit',name='图稿.png',pinned=True,category='样张')),
    ]:
        r = owner.post(root,files={'file':(NAME,PNG,'image/png')},timeout=10)
        assert r.status_code == 200
        fid = r.json()['file_id']
        path = root+'/'+str(fid)+action

        def current():
            return request('/drive/files?file_id='+str(fid))['files'][0]

        before = current()
        rev = before['revision']
        payload = dict(fields,revision=rev)
        changes = [{'wrong':1},{'owner_id':None},{'revision':0},{'revision':1.0},{'revision':str(rev)}]
        if action:
            changes += [dict.fromkeys(fields,0),{'pinned':True}]
        else:
            changes += [{'category':'台'*121},{'name':'图'*256},{'pinned':1}]
        state = snapshot(db,fid,task,project)
        assert state
        for i, body in enumerate([payload | x for x in changes]+[list(payload.values())]):
            response = owner.request(method,path,json=body,timeout=10)
            assert response.status_code == 422, (action,i,response.status_code)
        assert snapshot(db,fid,task,project)==state and current()==before
        response = other.request(method,path,json=payload,timeout=10)
        assert response.status_code in (403,404), (action,response.status_code)
        assert snapshot(db,fid,task,project)==state and current()==before
        data = payload | {'$schema':123}
        response = owner.request(method,path,json=data,timeout=10)
        assert response.status_code==200, (action,response.status_code)
        after = current()
        assert after['revision']==rev+1
        if not action:
            assert after['file']['name']==fields['name'] and after['pinned'] and after['category']=='样张'
        elif action=='/attach':
            assert sql(db,f"SELECT count(*) FROM task_attachments WHERE task_id={task} AND file_id={fid}")=='1'
        else:
            assert sql(db,f"SELECT background_file_id FROM projects WHERE id={project}")==str(fid)
        stale = snapshot(db,fid,task,project)
        assert owner.request(method,path,json=data,timeout=10).status_code==409
        assert snapshot(db,fid,task,project)==stale and current()==after
        print('PASS',action or 'edit','unknown keys, denied write, schema metadata, committed state and stale replay',flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        files=Path(work)/'files'
        files.mkdir()
        archive=Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        for server in (old,new):
            print(server.__name__,flush=True)
            with server(db, files) as base:
                exercise(base,db,server is new)


if __name__=='__main__':
    main()
