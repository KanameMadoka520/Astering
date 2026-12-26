"""Cross-version view edits, column fallback, lock scopes and position preservation."""
from roundtrip import clients, rehearse


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
    views = '/projects/9/views'
    foreign = '/projects/10/views'
    def verify_filter(path, ids):
        groups = req(path+'/buckets/tasks?per_page=50',who=reader)['items']
        assert len(groups) == 3
        a,b,c = groups
        assert [x['id'] for x in groups] == [0,1,2]
        assert [x['count'] for x in groups]==[8,4,12]
        assert sorted(x['id'] for x in a['tasks']+b['tasks'])==sorted(ids)
        assert all(not x['done'] for x in a['tasks']) and all(x['done'] for x in b['tasks'])
        assert [x['id'] for x in c['tasks']]==ids
        req(path+'/buckets/tasks',who=stranger,status=(403,404))
        second=req(path+'/buckets/tasks?per_page=3&page=2')['items']
        for before, after in zip(groups,second):
            assert [x['id'] for x in after['tasks']]==[x['id'] for x in before['tasks'][3:6]]
    for path, end, ids, computed in previous:
        verify_filter(computed,ids)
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
    computer = req(views,dict(title='自动分栏',view_kind='kanban',bucket_configuration_mode='filter',
       bucket_configuration=[dict(title=k,filter=dict(filter=q)) for k,q in [
          ('待完成','done = false'),('已完成','done = true'),('所有卡片','id > 0')]]),status=201)
    computed=views+'/'+str(computer['id'])
    verify_filter(computed,ids)
    previous.append((path,middle['id'],ids,computed))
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
