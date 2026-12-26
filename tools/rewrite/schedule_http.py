"""Authenticated, isolated tests for the list/table/gantt time contract."""
from urllib.parse import urlencode
from http_lab import call, reader, replace

zero = '0001-01-01T00:00:00Z'
p = next(p for p in call('/projects')['items'] if p['identifier']=='SEA')
project=call('/projects',dict(title='时间标记与提醒',parent_project_id=p['id']))
root = f"/projects/{project['id']}"
path = root + '/tasks'
base = root + '/views/'
def view(kind):
    return base+str(next(v['id'] for v in project['views'] if v['view_kind']==kind))+'/tasks'

item=call(path,dict(title='两侧跨过筛选窗口',start_date='2026-03-01T10:00:00+08:00',
    end_date='2026-03-23T12:00:00+08:00',due_date='2026-03-15T12:00:00+08:00',
    reminders=[dict(relative_to='due_date',relative_period=-600)]))
target='/tasks/'+str(item['id'])
assert item['start_date']=='2026-03-01T02:00:00Z'
assert item['reminders'][0]['reminder']=='2026-03-15T03:50:00Z'
assert call(target,replace('due_date',zero),'PATCH')['reminders'][0]['reminder']==zero
test=[dict(op='test',path='/due_date',value=zero)]
ops=test+replace('due_date','2026-03-28T13:30:00Z')
assert call(target,ops,'PATCH')['reminders'][0]['reminder']=='2026-03-28T13:20:00Z'
call(target,ops,'PATCH',status=(409,))
call(target,replace('title','修改')+replace('end_date','invalid'),'PATCH',status=(422,))
assert call(target)['title']==item['title']
call(target,replace('end_date',zero),'PATCH',reader,(403,))
call(target,replace('reminders',[dict(relative_to='missing')]),'PATCH',status=(400,))
assert call(target)['reminders'][0]['reminder']=='2026-03-28T13:20:00Z'
print('Timestamp offsets, reminder recalculation, stale update and rollback OK',flush=True)
d=call(path,dict(title='仅截止日期',due_date='2026-03-15T10:00:00Z',priority=3))
call(path,dict(title='未排期',done=True))
call(path,dict(title='另一个时段',start_date='2026-04-04T10:00:00Z',end_date='2026-04-07T10:00:00Z',due_date='2026-04-07T11:00:00Z'))
call(path,dict(title='合规全天',all_day=True,all_day_start='2026-03-14',all_day_end='2026-03-15'))
call(path,dict(title='错误全天',all_day=True,all_day_start='2026-03-14',all_day_end='2026-03-14'),status=(422,))
call(path,dict(title='冲突时段',all_day=True,all_day_start='2026-03-14',all_day_end='2026-03-15',start_date='2026-03-14T12:00:00Z'),status=(422,))
saved=call(target,replace('start_date',zero)+replace('end_date',zero)+replace('all_day',True)+
                replace('all_day_start','2026-03-05')+replace('all_day_end','2026-03-09'),'PATCH')
assert saved['all_day'] and saved['end_date']==zero
call(target,replace('all_day',False)+replace('all_day_start','')+replace('all_day_end','')+
    replace('start_date',item['start_date'])+replace('end_date',item['end_date']),'PATCH')
expr='((start_date >= "2026-03-10" && start_date <= "2026-03-20") || (end_date >= "2026-03-10" && end_date <= "2026-03-20") || (due_date >= "2026-03-10" && due_date <= "2026-03-20") || (start_date <= "2026-03-10" && end_date >= "2026-03-20") || (start_date <= "2026-03-10" && due_date >= "2026-03-20"))'
gantt = view('gantt')+'?'+urlencode(dict(filter=expr,sort_by=['start_date','done','id'],order_by=['asc','asc','desc']),doseq=True)
assert [v['id'] for v in call(gantt)['items']]==[item['id'],d['id']]
assert call(gantt+'&filter_include_nulls=true')['total']==4
assert call(view('list'))['total']==4
assert call(view('table')+'?sort_by=priority&order_by=desc')['items'][0]['id']==d['id']
for key in ('title','index','done_at','updated','created','start_date','end_date','percent_done','priority','done'):
    for order in ['asc','desc']:
        assert call(view('table')+f'?sort_by={key}&order_by={order}&per_page=3&page=2')['total']==5
print('Civil day, typed filters, Gantt expression, view preset and 20 sort combinations OK')
