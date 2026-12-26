"""Reparent, archive and access inheritance in the isolated lab."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
from http_lab import call, editor, reader, replace, owner

def create(name,parent=0):
    return call('/projects',dict(title=name+'-'+uuid4().hex[:6],parent_project_id=parent))['id']

def path(pid):
    return '/projects/'+str(pid)

def move(pid,target,auth=owner,status=(200,)):
    return call(path(pid),replace('parent_project_id',target),'PATCH',auth,status)

def archive(pid,value,status=(200,)):
    return call(path(pid),replace('is_archived',value),'PATCH',status=status)

shared=next(p['id'] for p in call('/projects')['items'] if p['identifier']=='SEA')
a,b=create('A',shared),create('B')
c=create('C',a)
d=create('D',c)
assert call(path(d),auth=reader)['max_permission']==0
move(a,0,editor,(403,))
assert move(a,a,status=(412,))['code']==3010
assert move(a,d,status=(412,))['code']==3011
assert move(a,b)['parent_project_id']==b
call(path(d),auth=reader,status=(403,))
assert move(c,shared)['parent_project_id']==shared
assert call(path(d),auth=reader)['max_permission']==0
assert move(c,0)['parent_project_id']==0
call(path(d),auth=reader,status=(403,))
print('Inherited grants checked through 3 levels, detach, cycles, and non-admin move refused')
assert archive(d,True)['is_archived']
call(path(c),replace('title','活跃父项目'),'PATCH')
assert call(path(d))['is_archived']
assert archive(c,True)['is_archived']
assert archive(d,False,status=(412,))['code']==3016
assert call(path(d)+'/tasks',dict(title='拒绝插入'),status=(412,))['code']==3008
assert call(path(c)+'/completion',dict(completed=True))['is_completed']
assert not archive(c,False)['is_archived']
assert not call(path(d))['is_archived']
year=call(path(c))['created'][:4]
stats=call(f'/projects/history?year={year}&project={d}&kind=all')
assert [row['kind'] for row in stats['items']]==['unarchived','archived']
assert call(path(c),dict(title='保留上级关系',position=100),'PUT')['parent_project_id']==0
default_id=call('/user')['settings']['default_project_id']
if default_id:
    assert archive(default_id,True,status=(412,))['code']==3013
print('Archive cascade, unchanged archived child, unarchive, milestone and owner default checks passed')
e,f=create('E'),create('F')
def race(pair):
    return move(*pair, status=(200,409,412))
with ThreadPoolExecutor(2) as pool:
    results=list(pool.map(race,[(e,f),(f,e)]))
assert len([r for r in results if 'id' in r])==1
assert (call(path(e))['parent_project_id']==f)!=(call(path(f))['parent_project_id']==e)
print('Two competing moves commit exactly one direction')
