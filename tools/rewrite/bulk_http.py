"""Atomic bulk creation and position checks, using two actual .81 boots."""
import time
from roundtrip import clients, rehearse


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
    url = '/projects/9/tasks/bulk'
    def order():
        page = req('/projects/9/views/63/task-order?per_page=100',who=reader)
        return [r['id'] for r in page['items']]
    def verify(record):
        ids, start, bucket = record
        for offset in (0, 1, 2, 99):
            task=req('/tasks/'+str(ids[offset])+'?expand=buckets',who=editor)
            assert task['title']=='航线 '+str(offset)
            assert task['index']==start+offset
            assert task['project_id']==9
            assert task['created_by']['username']=='editor'
            assert bool(task.get('is_favorite'))==(offset==1)
            assert bool(task['done'])==(offset==2)
            if offset==1:
                assert any(b['id']==bucket for b in task['buckets'])
            if offset==0:
                assert task['all_day'] and task['all_day_end']=='2026-03-08'
        assert not req('/tasks/'+str(ids[1]))['is_favorite']
    for record in previous:
        verify(record)
    if previous:
        actual = order()
        assert actual==previous[-1][0][:len(actual)]
    if not keep:
        return
    before=order()
    bucket=req('/projects/9/views/64/buckets',dict(title='限流',limit=1),status=201)['id']
    data={'tasks':[{'title':'A'}]}
    req(url,data,who=reader,status=403)
    req(url,data,who=stranger,status=(403,404))
    req(url,{'tasks':[]},status=422)
    req(url,{'tasks':[{'title':'x'}]*101},status=422)
    req(url,{'tasks':[{'title':'x'},{'title':''}]},status=422)
    req(url,{'tasks':[{'title':'x'},{'title':'other','bucket_id':49}]},status=404)
    err=req(url,{'tasks':[{'title':'x','bucket_id':bucket},{'title':'ok'},{'title':'y','bucket_id':bucket}]},status=400)
    assert err['code']==4031 and 'index 2' in err['detail']
    assert order()==before
    tasks=[{'title':'航线 '+str(i),'project_id':10} for i in range(100)]
    tasks[0].update(all_day=True,all_day_start='2026-03-06',all_day_end='2026-03-08')
    tasks[1].update(is_favorite=True,bucket_id=bucket)
    tasks[2].update(done=True)
    t0=time.monotonic()
    result=req(url,{'tasks':tasks},who=editor,status=201)['tasks']
    print('100 tasks',round((time.monotonic()-t0)*1000,1),'ms',flush=True)
    assert len(result)==100 and [r['title'] for r in result]==[t['title'] for t in tasks]
    ids=[t['id'] for t in result]
    assert len(set(ids))==100
    assert result[1]['bucket_id']==bucket and result[1]['is_favorite']
    for view in (61,62,63,64):
        positions=[next(pos['position'] for pos in t['positions'] if pos['project_view_id']==view) for t in result]
        assert positions==sorted(set(positions)) and positions[0]>0
    actual=order()
    assert actual==ids[:len(actual)]
    visible=req("/projects/9/views/61/task-order?per_page=50",who=reader)["items"]
    assert [r["id"] for r in visible]==(ids[:2]+ids[3:])[:len(visible)]
    record=(ids,result[0]['index'],bucket)
    verify(record)
    previous.append(record)

if __name__=='__main__':
    rehearse(exercise)
