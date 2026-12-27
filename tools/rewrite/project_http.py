"""Project-level permissions, project lifetime and calendar boundaries on lab fixtures only."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
import subprocess

from http_lab import call, database, editor, owner, reader, replace, visitor

code = uuid4().hex[:8]
shared = next(p for p in call('/projects')['items'] if p['identifier'] == 'SEA')
parent = shared['id']
for who in [visitor, reader]:
    call('/projects', dict(parent_project_id=parent, title='拒绝插入'), auth=who, status=(403,))
call('/projects', dict(parent_project_id=-1, title='无效根'), status=(412,))
call('/projects', dict(title=' '), status=(422,))
payload = dict(title='跨年联合测绘', parent_project_id=parent, identifier=code, hex_color='#0284C7',
               is_favorite=True, description='<p>近岸记录</p><script>1</script>')


def create(_):
    return call('/projects', payload, auth=editor, status=(201, 400))


with ThreadPoolExecutor(2) as pool:
    results = list(pool.map(create, range(2)))
project, conflict = sorted(results, key=lambda row: 'id' not in row)
assert conflict['code'] == 3007
assert project['is_favorite'] and 'script' not in project['description']
assert project['identifier'] == code.upper() and project['hex_color'] == '0284C7'
pid = int(project['id'])
p = f'/projects/{pid}'
view = next(v for v in project['views'] if v['view_kind'] == 'kanban')
assert len(project['views']) == 4 and len(call(p+f"/views/{view['id']}/buckets")['items']) == 3
assert call(p, auth=reader)['max_permission'] == 0
assert call(p, auth=owner)['max_permission'] == 2
assert call(p, auth=editor)['max_permission'] == 2
call(p, auth=visitor, status=(403,))
call(p, replace('title','冒改'), 'PATCH', reader, (403,))
assert call(p,replace('title','航次准备'), 'PATCH', editor)['title'] == '航次准备'
assert call(p)['parent_project_id'] == parent
print('create, concurrent unique code, views, inherited admin, scoped favorite and rename OK', flush=True)
dates = p + '/completion'
task = call(p + '/tasks', dict(title='未完成'))
child = call('/projects', dict(title='子项目',parent_project_id=pid))
call(dates, dict(completed=True), auth=reader, status=(403,))
call(f'/projects/{parent}/completion',dict(completed=True), auth=editor, status=(403,))
assert call(dates, dict(completed=True), status=(201,))['is_completed']
assert call(dates, dict(completed=True))['is_completed']
assert not call(dates,dict(completed=False))['is_completed']
assert not call('/tasks/'+str(task['id']))['done']
assert not call('/projects/'+str(child['id']))['is_completed']
year = project['created'][:4]
history = f'/projects/history?project={pid}&year={year}'
assert call(history)['milestones'] == 1
assert call(history+'&kind=all')['milestones'] == 2
assert call(history,auth=visitor)['scope']['projects'] == 0
assert call(history,auth=reader)['items'][0]['title'] == '航次准备'
call(history+'&timezone=BadZone',status=(422,))
call(history+'&day=1800-01-01',status=(422,))
print('idempotent completion, reopen, child and task untouched, history ACL OK',flush=True)
# Insert deterministic civil dates only into this run's synthetic project.
subprocess.run(['docker','exec','-i','astering3-lab-db-1','psql','-X','-v','ON_ERROR_STOP=1','-U','lab',database],
  input=f"""INSERT INTO project_lifecycle_events(project_id,kind,occurred_at)
            VALUES ({pid},'archived','2019-12-31 16:01'),({pid},'archived',NULL);
            INSERT INTO project_lifecycle_events(project_id,kind,occurred_at)
            SELECT {pid},'reopened','2020-02-29 12:00' FROM generate_series(1,25);""",text=True,check=True)
history = f'/projects/history?project={pid}&year=2020'
assert call(history)['milestones'] == 0
assert call(history+'&timezone=Asia/Shanghai')['days'] == {'2020-01-01':1}
assert call(history+'&unknown=true')['items'][0]['occurred_at'].startswith('0001')
leap=call(history+'&kind=all&day=2020-02-29&page=2')
assert leap['total']==25 and len(leap['items'])==1 and leap['total_pages']==2
print('Shanghai vs UTC, unknown legacy dates, leap day and second page OK')

# Dates use .81's UTC storage and exclusive civil all-day end.
for i,columns in enumerate([
    "start_date='2019-12-31 16:15',end_date='2020-01-03 15:00',due_date='2020-01-01',done=true,done_at='2020-01-01 16:00'",
    "all_day=true,all_day_start='2020-02-28',all_day_end='2020-03-01'",
    "start_date='2020-01-03 01:00',end_date='2020-01-01',due_date='2020-03-20'",
    "start_date='2020-03-08 05:30',end_date='2020-03-09 04:10'",
    "start_date='2020-04-04'",
    "start_date='2020-02-29 00:01',end_date='2020-02-29 04:00'"]):
    item=call(p+'/tasks',dict(title='日期样本 '+str(i)))
    subprocess.run(['docker','exec','-i','astering3-lab-db-1','psql','-X','-v','ON_ERROR_STOP=1','-U','lab',database],
        input=f"UPDATE tasks SET {columns} WHERE id={int(item['id'])} AND project_id={pid}", text=True,check=True)
timeline = f'/projects/timeline?project={pid}&year=2020'
a=call(timeline+'&timezone=Asia/Shanghai')
assert (a['dated_tasks'],a['invalid_tasks'],a['undated_tasks'],a['incomplete_tasks'],a['excluded_tasks'])==(5,1,1,1,2),a
assert a['scheduled_days']==7 and a['elapsed_days']==6 and a['first_year']==2020
assert a['days']['2020-02-29']['scheduled_projects']==1 and '2020-03-01' not in a['days']
assert a['days']['2020-03-20']['deadlines']==1
assert a['items'][0]['scheduled_spans'][0]==dict(start='2020-01-01',end='2020-01-03')
assert call(timeline+'&timezone=America/New_York')['items'][0]['scheduled_spans'][-1]==dict(start='2020-03-08',end='2020-03-09')
assert call(timeline)['first_year']==2019
assert call(timeline+'&day=2020-02-12')['total']==0
assert call(timeline,auth=visitor)['excluded_tasks']==0
assert call(timeline,auth=visitor)['first_year']==0
call(timeline+'&day=2020-02-31',status=(422,))
call(timeline+'&timezone=BadZone',status=(422,))
print('Civil day, DST, overlaps, valid deadline despite negative interval and scoped exclusion counters OK')
