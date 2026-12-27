"""Cross-project task links, cycle races and short URLs on disposable lab records."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
from http_lab import call, database, base, owner, reader, editor, visitor
import subprocess

def sql(query):
    subprocess.run(['docker','exec','-i','astering3-lab-db-1','psql','-X','-v','ON_ERROR_STOP=1','-U','lab',database],input=query,text=True,check=True)
shared=next(p['id'] for p in call('/projects')['items'] if p['identifier']=='SEA')
code='R'+uuid4().hex[:6]
def project(name,parent=0,identifier=''):
    p=call('/projects',dict(title=name,parent_project_id=parent,identifier=identifier))
    return p['id']
def task(pid,name):
    return call(f'/projects/{pid}/tasks',dict(title=name))['id']
def url(i):
    return f'/tasks/{i}'
def connect(a,b,kind='subtask',auth=owner,status=(201,)):
    return call(url(a)+'/relations',dict(other_task_id=b,relation_kind=kind),auth=auth,status=status)
def remove(a,b,kind,auth=owner):
    r=auth.delete(base+url(a)+f'/relations/{kind}/{b}',timeout=8,allow_redirects=False)
    assert r.status_code==204 and r.content==b'',r.status_code
p=project('共享水深图',shared,code)
q=project('个人航线')
a,b,c=[task(p,'航次 '+str(n)) for n in range(3)]
d=task(q,'私有的起点')
assert call(f'/projects/{code.lower()}/tasks/by-index/1')['id']==a
assert call(f'/projects/{p}/tasks/by-index/2')['id']==b
call(f'/projects/{p}/tasks/by-index/3',auth=visitor,status=(403,))
link=connect(a,b,auth=editor)
assert link['created_by']['username']=='editor'
assert call(url(b))['related_tasks']['parenttask'][0]['id']==a
assert connect(a,b,status=(409,))['code']==4008
assert connect(a,a,status=(400,))['code']==4010
connect(b,c)
assert connect(c,a,status=(409,))['code']==4023
connect(a,c,auth=reader,status=(403,))
connect(a,d,auth=editor,status=(403,))
connect(a,d,'related')
assert call(url(a))['related_tasks']['related'][0]['id']==d
assert not call(url(a),auth=reader)['related_tasks'].get('related')
call(url(a)+f'/relations/related/{d}',method='DELETE',auth=editor,status=(403,))
remove(a,d,'related')
remove(b,a,'parenttask',editor)
assert not call(url(a))['related_tasks'].get('subtask')
assert not call(url(b))['related_tasks'].get('parenttask')
for kind,back in [('blocking','blocked'),('duplicateof','duplicates'),('precedes','follows'),('copiedfrom','copiedto')]:
    connect(a,b,kind)
    assert call(url(b))['related_tasks'][back][0]['id']==a
    remove(a,b,kind)
print('ACL, duplicate, cycle and all inverse types OK',flush=True)
e=task(project('并发 E'),'E')
f=task(project('并发 F'),'F')
g=task(project('并发 G'),'G')
h=task(project('并发 H'),'H')
connect(e,f)
connect(g,h)
with ThreadPoolExecutor(2) as pool:
    results=list(pool.map(lambda pair:connect(*pair,status=(201,409)),[(f,g),(h,e)]))
assert len([r for r in results if r.get('code')==4023])==1
print('Concurrent non-adjacent edges cannot close a cycle',flush=True)
uid=call('/user')['id']
sql(f"""INSERT INTO task_index_aliases(project_id,index,task_id) VALUES ({p},98,{d}),({p},99,{c});
INSERT INTO task_unread_statuses(task_id,user_id) VALUES ({c},{uid});""")
redirect=f'/projects/{p}/tasks/by-index/'
call(redirect+'98',auth=reader,status=(403,))
call(redirect+'99',auth=visitor,status=(403,))
r=reader.get(base+redirect+'99?expand=buckets',allow_redirects=False,timeout=10)
assert r.status_code==307 and r.headers['Location']==f'/api/v2/projects/{p}/tasks/by-index/3?expand=buckets'
assert call(url(c)+'?expand=is_unread')['is_unread']
for who in [visitor,owner,owner]:
    assert call(url(c)+'/read',method='PUT',auth=who)['message']=='success'
    assert bool(call(url(c)+'?expand=is_unread').get('is_unread'))==(who==visitor)
print('Only readable alias targets redirect, query preserved and mark-read scoped to caller')
