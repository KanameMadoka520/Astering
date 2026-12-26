"""Calendar day, overlap, pager and authorization regression for the synthetic lab."""
from urllib.parse import urlencode

from compare_lab import check, old, reference
from http_lab import call, visitor

url = "/tasks/calendar?"
args = dict(timezone="America/New_York", project_id=12, to="2027-01-05", done="all")
args["from"] = "2026-12-24"
for zone in ["America/New_York", "UTC", "Asia/Shanghai", "Pacific/Kiritimati"]:
    for opts in [dict(done="open"),dict(done="done",per_page=4),dict(page=3,per_page=22),dict(page=2048)]:
        check(url+urlencode({**args,"timezone":zone,**opts}))
for zone,start,end in [
    ('America/New_York','2024-03-10','2024-03-11'),
    ('America/New_York','2024-11-03','2024-11-04'),
    ('America/Santiago','2024-09-08','2024-09-09'),
    ('Asia/Shanghai','2023-12-31','2024-03-02')
]:
    check(url+urlencode({"from":start,"to":end,"timezone":zone}))
print("20 old/new responses match including DST, leap year, empty pages and actual task items",flush=True)
for path in ["from=2011-12-29&to=2011-12-31&timezone=Pacific/Apia",
             "from=2024-01-01&to=2024-03-04",
             "from=2024-01-01&to=2024-02-30",
             "from=2024-01-01&to=2024-01-05&timezone=not_a_zone"]:
    assert reference.get(old+url+path,timeout=10).status_code==400
    call(url+path,status=(400,))
pid=call("/projects",dict(title="日历范围"))["id"]
target=f"/projects/{pid}/tasks"
ids=[]
for title,fields in [
    ("跨日",dict(start_date="2026-12-24T05:10:00Z",end_date="2026-12-26T14:00:00Z")),
    ("截止时刻",dict(due_date="2026-12-25T05:00:00Z")),
    ("全天",dict(all_day=True,all_day_start="2026-12-25",all_day_end="2026-12-26")),
    ("次日零点",dict(start_date="2026-12-26T05:00:00Z")),
    ("未安排",{}),
]:
    ids.append(call(target,{**fields,"title":title})["id"])
range_url=url+urlencode({"project_id":pid,"timezone":"America/New_York","from":"2026-12-25","to":"2026-12-26"})
assert [t["id"] for t in call(range_url)["items"]]==ids[:3]
assert call(range_url,auth=visitor)["total"]==0
label=call('/labels',dict(title='日历标记'))["id"]
call(f'/tasks/{ids[1]}/labels',dict(label_id=label))
query={'filter':f"done = false && due_date >= '2026-12-25' && labels in {label}, {label+1}",'filter_timezone':'America/New_York','sort_by':['due_date','id'],'order_by':['asc','desc']}
assert [r['id'] for r in call(target+'?'+urlencode(query,doseq=True))['items']]==ids[1:2]
call('/projects/'+str(pid),[dict(op="replace",path="/is_archived",value=True)],'PATCH')
assert call(range_url)["total"]==0 and call(range_url+"&include_archived=true")["total"]==3
print("Skipped day, invalid input, archive, half-open edges, label membership and outsider scope OK")
