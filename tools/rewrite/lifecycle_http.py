"""Soft deletion must remove task visibility, never the owner's stored file."""
from legacy_task_clock import legacy_task_clock
from roundtrip import clients, rehearse

def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
    def check(tid, fid, aid):
        path = f'/tasks/{tid}'
        for actor in (owner, reader, editor):
            req(path, who=actor, status=(403,404))
            req(path+'/comments', who=actor, status=(403,404))
            req(path+f'/attachments/{aid}', who=actor, status=(403,404))
        req(path, method='DELETE', status=(403,404))
        items = req('/projects/9/tasks?per_page=50')['items']
        assert all(t['id'] != tid for t in items)
        items = req('/projects/9/views/61/task-order')['items']
        assert all(t['id'] != tid for t in items)
        file = f'/drive/files/{fid}/download'
        assert owner.get(base+'/v2'+file,timeout=10).content==b'archive record'
        req(file, who=reader, status=404)
    for record in previous:
        check(*record)
    if not keep:
        return
    tid = req('/projects/9/tasks',dict(title='存档底稿'),status=201)['id']
    path = f'/tasks/{tid}'
    with legacy_task_clock(base, tid) as clock:
        with clock(1):
            req(path+'/comments',dict(comment='a record'),status=201)
        with clock(1):
            response = owner.post(base+'/v2'+path+'/attachments',
                                  files={'files': ('log.txt', b'archive record')}, timeout=15)
            assert response.status_code == 201
    attachment = response.json()['success'][0]
    for actor in (reader,stranger):
        req(path,method='DELETE',who=actor,status=(403,404))
    assert req(path,who=reader)['id']==tid
    if previous:
        revision = req(path)['updated']
        req(path,[dict(op='replace',path='/title',value='已校对')],method='PATCH')
        editor.headers['X-Astering-Task-Updated'] = revision
        req(path,method='DELETE',who=editor,status=409)
        editor.headers['X-Astering-Task-Updated'] = req(path)['updated']
    req(path,method='DELETE',who=editor,status=204)
    record = (tid, attachment['file']['id'], attachment['id'])
    check(*record)
    previous.append(record)

if __name__ == '__main__':
    rehearse(exercise)
