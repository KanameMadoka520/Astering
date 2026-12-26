"""Cross-version view edits, column fallback, lock scopes and position preservation."""
from roundtrip import clients, rehearse


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
    views = '/projects/9/views'
    foreign = '/projects/10/views'
    for path, end, ids in previous:
        stored = req(path, who=reader)
        assert stored['title'] == '保留资料' and stored['max_permission'] == 0
        assert stored['default_bucket_id'] == stored['done_bucket_id'] == 0
        assert stored['bucket_configuration_mode'] == 'manual'
        buckets = req(path+'/buckets/tasks?per_page=50')['items']
        assert len(buckets)==1 and buckets[0]['id'] == end
        assert [x['id'] for x in buckets[0]['tasks']]==ids
    if not keep:
        return
    initial = dict(view_kind='kanban',title='跨版本',position=501)
    for who in [reader,editor,stranger]:
        req(views,initial,who=who,status=(403,404))
    created=req(views, initial,status=201)
    path=views+'/'+str(created['id'])
    assert created['default_bucket_id'] and created['done_bucket_id']
    assert created['bucket_configuration_mode']=='manual'
    assert req(path)['max_permission']==2
    req(path,method='DELETE',who=editor,status=403)
    req(foreign+'/'+str(created['id']),method='DELETE',status=(403,404))
    buckets=path+'/buckets'
    def read():
        return req(buckets+'/tasks?per_page=50')['items']
    start,middle,done=read()
    assert start['id']==created['default_bucket_id'] and done['id']==created['done_bucket_id']
    assert [b['title'] for b in (start,middle,done)]==['To-Do','Doing','Done']
    ids=[x['id'] for x in start['tasks']]
    assert len(ids)==12 and len(ids)==len(set(ids)), [(b['count'],len(b['tasks'] or [])) for b in (start,middle,done)]
    req(path,[dict(op='replace',path='/title',value='不可见')],'PATCH',reader,403)
    req(path,[dict(op='replace',path='/done_bucket_id',value=46)],'PATCH',status=(400,422))
    renamed=req(path,[dict(op='test',path='/title',value='跨版本'),
                      dict(op='replace',path='/title',value='保留资料')],'PATCH')
    assert renamed['title']=='保留资料'
    req(buckets+'/46',method='DELETE',status=(400,403,404))
    for lane in [start,done]:
        at=buckets+'/'+str(lane['id'])
        req(at,method='DELETE',who=reader,status=403)
        req(at,method='DELETE',who=editor,status=204)
    [left]=read()
    assert [x['id'] for x in left['tasks']]==ids
    assert req(buckets+'/'+str(middle['id']),method='DELETE',status=412)['code']==10003
    previous.append((path,middle['id'],ids))
    second=req(views,dict(title='排序',view_kind='table'),status=201)
    alt=views+'/'+str(second['id'])
    assert second['position']==second['id']*65536
    req(alt,dict(title='转换',view_kind='kanban'),'PUT')
    assert len(req(alt+'/buckets')['items'])==3
    req(alt,dict(title='过渡',view_kind='list'),'PUT')
    req(alt,dict(title='再转换',view_kind='kanban'),'PUT')
    again=req(alt+'/buckets/tasks?per_page=50')['items']
    assert len(again)==3 and [x['id'] for x in again[0]['tasks']]==ids
    req(alt,method='DELETE',status=204)
    req(alt,status=(403,404))
    assert req('/tasks/'+str(ids[0]))['project_id']==9


if __name__ == '__main__':
    rehearse(exercise)
