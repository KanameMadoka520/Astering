"""Cross-project edits. Rehearse on an isolated clone, never on a production database."""
from concurrent.futures import ThreadPoolExecutor
from time import monotonic, sleep
from restore import created, out, psql
from roundtrip import clients,rehearse


def task_version(key):
    # This serial semantics test compares completed operations. On .81 the
    # comment response can precede its task-update listener. Observe that
    # commit even when timestamps have the same second. Never retry a write.
    # attachment_contention.py separately forces overlapping transactions.
    db, = created
    value = out(*psql, db, "-c", f"SELECT xmin::text FROM tasks WHERE id={int(key)}")
    assert value.isdecimal()
    return value


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger=clients(base)
    route='/tasks/bulk'
    def task(tid):return '/tasks/'+str(tid)
    def inspect(tid):return req(task(tid),who=reader)
    def verify(record):
        old, dest, first, second, before, merged, document=record
        one,two=map(inspect,(first,second))
        assert one['priority']==two['priority'] and one['priority'] in [2,3]
        assert one['project_id']==dest and two['project_id']==old
        assert one['index']==merged and one['index']>1
        assert one['title']=='文稿复查' and one['description']=='<p>Alpine</p>'
        assert two['title']=='观测复查' and two['hex_color']=='00aa11'
        assert one['all_day_end']=='2026-03-10'
        assert not one['is_favorite'] and req(task(first))['is_favorite']
        old_url=f'/projects/{old}/tasks/by-index/{before}'
        assert req(old_url,who=reader)['id']==first
        assert req(f'/projects/{dest}/tasks/by-index/{merged}',who=reader)['id']==first
        assert req(task(first)+'/comments')['items'][0]['comment']=='comment'
        assert req(task(first)+'?expand=buckets')['buckets'][0]['project_view_id'] in [v['id'] for v in req(f'/projects/{dest}/views')['items']]
        req(task(first),who=stranger,status=(403,404))
        asset=task(first)+'/attachments/'+str(document)
        assert reader.get(base+'/v2'+asset,timeout=10).content==b'field record'
        req(asset,who=stranger,status=(403,404))
    for record in previous:verify(record)
    if not keep:return
    def create(pid,title):
        return req(f'/projects/{pid}/tasks',dict(title=title),status=201)
    old,dest,hidden=[req('/projects',dict(title=title,parent_project_id=parent),status=201)['id']
        for title,parent in [('计划',9),('执行',9),('私人',0)]]
    x=create(old,'草稿')
    first=x['id']
    before=x['index']
    second=create(old,'观测复查')['id']
    private=create(hidden,'内部资料')['id']
    create(dest,'编目')
    pending = task_version(first)
    req(task(first)+'/comments',dict(comment='comment'),status=201)
    deadline = monotonic() + 8
    while task_version(first) == pending:
        if monotonic() >= deadline:
            raise TimeoutError("Comment activity never reached the task")
        sleep(.025)
    def attach(key):
        res=owner.post(base+'/v2'+task(key)+'/attachments', files={'files': ('log.txt', b'field record')}, timeout=15)
        assert res.status_code==201
        return res.json()['success'][0]['id']
    document=attach(first)
    req(route,dict(task_ids=[],fields=['priority']),method='PUT',status=400)
    assert req(route,dict(task_ids=[first],fields=[]),method='PUT',status=400)['code']==4036
    assert req(route,dict(task_ids=[first],fields=['unknown'],values={}),method='PUT',status=400)['code']==4027
    payload=dict(task_ids=[first,private],fields=['priority'],values=dict(priority=5))
    req(route,payload,'PUT',editor,403)
    assert not inspect(first)['priority']
    req(route,dict(payload,task_ids=[first,999999999]),'PUT',editor,404)
    req(route,dict(payload,task_ids=[first,second]),'PUT',reader,403)
    req(route,dict(task_ids=[first],fields=['project_id'],values=dict(project_id=hidden)),'PUT',editor,403)
    assert inspect(first)['project_id']==old
    saved=req(route,dict(task_ids=[second,first,second],fields=['hex_color','priority'],values=dict(hex_color='00aa11',priority=5,done=True)),'PUT',editor)
    assert [t['id'] for t in saved['tasks']]==[second,first]
    assert not inspect(second)['done']
    value=dict(title='文稿复查',project_id=dest,description='<p>Alpine</p>',all_day=True,
               all_day_start='2026-03-07',all_day_end='2026-03-10',is_favorite=True)
    req(task(first),value,'PUT',reader,403)
    updated=req(task(first),value,'PUT')
    assert not updated['priority'] and not updated['hex_color']
    def write(n):
        data=dict(task_ids=[first,second] if n==2 else [second,first],fields=['priority'],values={'priority':n})
        return req(route,data,'PUT',owner if n==2 else editor,status=200)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(write,[2,3]))
    if previous:
        third=create(old,'归档后核对')
        key=third['id']
        asset=task(key)+'/attachments/'+str(attach(key))
        third=inspect(key)
        assert reader.get(base+'/v2'+asset,timeout=10).content==b'field record'
        def relocate(who, stamp, target, status):
            return req(task(key),[
                dict(op='test',path='/project_id',value=old),
                dict(op='test',path='/updated',value=stamp),
                dict(op='test',path='/index',value=third['index']),
                dict(op='replace',path='/project_id',value=target),
                dict(op='test',path='/project_id',value=target),
            ],'PATCH',who,status)
        relocate(editor,third['updated'],hidden,403)
        relocate(editor,'2001-01-01T00:00:00Z',dest,409)
        assert inspect(key)['project_id']==old
        moved=relocate(owner,third['updated'],hidden,200)
        assert moved['project_id']==hidden and moved['updated']!=third['updated']
        req(task(key),who=reader,status=(403,404))
        req(asset,who=reader,status=(403,404))
        assert owner.get(base+'/v2'+asset,timeout=10).content==b'field record'
        req(f"/projects/{old}/tasks/by-index/{third['index']}",who=reader,status=(403,404))
    record=(old,dest,first,second,before,updated['index'],document)
    verify(record)
    previous.append(record)

if __name__=='__main__':rehearse(exercise)
