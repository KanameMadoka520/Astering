"""Recurrence through calendar, task PATCH and drag. Only lab data."""
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from http_lab import call, replace, reader, editor, visitor, owner, base

sea = next(p for p in call('/projects?per_page=50')['items'] if p['identifier']=='SEA')
p = call('/projects',dict(title='周期工作台', parent_project_id=sea['id']))
v = next(v for v in p['views'] if v['view_kind']=='kanban')
pid, view = p['id'], v['id']
bucket=f"/projects/{pid}/views/{view}/buckets"
default, done = v['default_bucket_id'],v['done_bucket_id']
middle = next(b['id'] for b in call(bucket)['items'] if b['id'] not in (default,done))
create=f"/projects/{pid}/tasks"
def new(**fields):
    task=call(create,dict(title='周期',**fields))
    return '/tasks/'+str(task['id']),task
finish=replace('done',True)
path,t=new(repeat_mode=1,bucket_id=middle,due_date='2028-01-31T12:00:00Z',
    start_date='2028-01-31T20:00:00Z',end_date='2028-02-01T04:00:00Z',
    reminders=[dict(relative_to='due_date',relative_period=-600)])
policy=path+'/repeat-buckets/'+str(view)
assert call(policy,auth=reader)['repeat_return_mode']=='default'
call(policy,auth=visitor,status=(403,404))
call(policy,dict(repeat_return_mode='keep'),'PUT',reader,(403,))
for b in (0,done,sea['views'][-1]['default_bucket_id']):
    call(policy,dict(repeat_return_mode='bucket',repeat_return_bucket_id=b),'PUT',editor,(422,))
assert call(policy,dict(repeat_return_mode='keep'),'PUT',editor)['repeat_return_mode']=='keep'
assert call(path,finish,'PATCH',reader,(403,))
result=call(path,finish,'PATCH',editor)
assert not result['done'] and result['done_at']!=t['done_at']
assert result['due_date']=='2028-02-29T12:00:00Z' and result['end_date']=='2028-03-01T04:00:00Z'
assert result['reminders'][0]['reminder']=='2028-02-29T11:50:00Z'
assert result['buckets'][0]['id']==middle
move=bucket+'/'+str(done)+'/tasks'
request=dict(task_id=t['id'],from_bucket_id=middle,expected_done_at=result['done_at'])
drag=call(move,request,'PUT')
assert drag['bucket_id']==middle and drag['task']['due_date']=='2028-03-29T12:00:00Z'
call(move,request,'PUT',status=(409,))
assert call(policy,dict(repeat_return_mode='bucket',repeat_return_bucket_id=default),'PUT')['repeat_return_bucket_id']==default
assert call(path,finish,'PATCH')['buckets'][0]['id']==default
print('Monthly clamp, duration, ACLs, relative reminder, lane policies and duplicate drag OK',flush=True)
path,t=new(all_day=True,all_day_start='2028-01-31',all_day_end='2028-02-02',repeat_mode=1)
ops=[dict(op='test',path='/done_at',value=t['done_at'])]+finish
def compete(session):
    return session.patch(base+path,json=ops,timeout=10).status_code
with ThreadPoolExecutor(2) as pool:
    assert sorted(pool.map(compete,[owner,editor]))==[200,409]
res=call(path)
assert res['all_day_start']=='2028-02-29' and res['all_day_end']=='2028-03-02'
call(path,replace('repeat_mode',0)+replace('repeat_after',1),'PATCH',status=(422,))
assert call(path)['repeat_mode']==1
for n in [315360001,-1,1.3,'2',None]:
    call(path,replace('repeat_after',n),'PATCH',status=(422,))
path,t=new(repeat_mode=2,repeat_after=7200,due_date='2000-01-01T00:00:00Z',start_date='1999-12-31T23:00:00Z',
    reminders=[dict(reminder='2020-03-01T12:01:00Z'),dict(reminder='2020-03-01T12:02:00Z')])
r=call(path,finish,'PATCH')
def diff(a,b):
    return (datetime.fromisoformat(a.replace('Z','+00:00'))-datetime.fromisoformat(b.replace('Z','+00:00'))).total_seconds()
assert diff(r['due_date'],r['done_at'])==7200 and diff(r['due_date'],r['start_date'])==3600
assert diff(r['reminders'][1]['reminder'],r['reminders'][0]['reminder'])==60
path,t=new(repeat_after=1,due_date='1900-01-01T00:00:00Z')
r=call(path,finish,'PATCH')
assert 0<diff(r['due_date'],r['done_at'])<=1
print('Concurrent edits, civil days, invalid repeat rollback, offsets and second-level catchup OK')
switch = [dict(op='test',path='/repeat_return_mode',value='bucket')]+replace('repeat_return_mode','default')+replace('repeat_return_bucket_id',0)
call(policy,switch,'PATCH',reader,(403,))
assert call(policy,switch,'PATCH',editor)['repeat_return_mode']=='default'
call(policy,switch,'PATCH',editor,(409,))
call(policy,replace('task_id',1),'PATCH',editor,(422,))
print('Return bucket PATCH compare-and-set, read-only path and grant checks OK')
