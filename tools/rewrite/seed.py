"""Generate signed-in fixtures only on the egress-isolated .81 lab network."""
import os
import subprocess
from urllib.parse import urlparse
import requests

api = os.environ["LAB_OLD"] + "/api/v2"
passwd = os.environ["LAB_LOGIN"]
compose = ["docker", "compose", "-f", "compose.yml"]
baseline = subprocess.check_output(compose + ["ps", "-q", "baseline"], text=True).strip()
address = subprocess.check_output(["docker", "inspect", "-f",
    '{{(index .NetworkSettings.Networks "astering3-lab_default").IPAddress}}', baseline], text=True).strip()
assert address and urlparse(api).netloc == address + ":3456"
client = requests.Session()
client.trust_env = False


def call(verb, path, **body):
    response = client.request(verb, api + path, json=body or None, timeout=15, allow_redirects=False)
    if response.status_code not in (200, 201, 204):
        raise SystemExit(f"lab fixture failed for {verb} {path} (HTTP {response.status_code})")
    return response.json() if response.content else {}


for username in ("mapper", "reader", "editor", "visitor"):
    call("POST", "/register", username=username, password=passwd,
         email=username + "@example.test", language="zh-CN")
token = call("POST", "/login", username="mapper", password=passwd)["token"]
client.headers["Authorization"] = "Bearer " + token
actor = call("GET", "/user")["id"]
sql = ["BEGIN;"]
names = [
    "确认潮位监测站的安装位置", "绘制近岸底质分布图", "整理上月的水文日志",
    "实测码头到浮标的信号覆盖", "复核四号测站的经纬度", "准备下一航次的采样瓶和过滤装置",
    "讨论连续监测设备的供电方案", "校准多波束测深仪", "复测异常剖面",
    "归档原始航迹与拍摄样片", "向协作组同步野外记录", "完成海图图例的中英文校对",
]
for title, code, size, columns in (
        ("海岸测绘计划", "SEA", 12, 3), ("轨道观测与资料整理", "LINE", 24, 5),
        ("极地站联合研究", "ICE", 1000, 12), ("地貌样本库", "ATLAS", 10000, 30)):
    project = call("POST", "/projects", title=title, identifier=code)
    pid = project["id"]
    view = next(v for v in project["views"] if v["view_kind"] == "kanban")
    vid = view["id"]
    path = f"/projects/{pid}/views/{vid}/buckets"
    call("POST", f"/projects/{pid}/users", username="reader", permission=0)
    call("POST", f"/projects/{pid}/users", username="editor", permission=1)
    buckets = call("GET", path)["items"]
    for i in range(columns - len(buckets)):
        buckets.append(call("POST", path, title="复核", position=201 + i))
    buckets.sort(key=lambda b: b["position"])
    labels = ["待安排", "进行中", "待复核", "协作交接"]
    for i, b in enumerate(buckets):
        name = "已完成" if i == columns - 1 else labels[i] if i < 4 else f"采样区 {i + 1:02d}"
        call("PUT", path + "/" + str(b["id"]), title=name, position=100*(i+1), limit=0)
    ids = ",".join(str(int(b["id"])) for b in buckets)
    titles = ",".join("'" + s + "'" for s in names)
    print(code, pid, vid, ids, flush=True)
    # Large fixtures are inserted in sets rather than flooding the HTTP server.
    sql.append(f"""
INSERT INTO tasks (title, description, project_id, done, done_at, due_date, priority, repeat_after, hex_color,
                   percent_done, index, uid, created, updated, created_by_id)
SELECT (ARRAY[{titles}])[1+((n-1)%12)] || CASE WHEN n > 12 THEN ' · ' || n::text ELSE '' END ||
       CASE WHEN n % 43=0 THEN repeat(' 复杂沿岸地貌与风浪影响范围 Coastal bathymetry / ',6) ELSE '' END,
       '<p>现场记录要附上坐标、采样标记和日期。</p>', {pid}, (n-1)%{columns}={columns-1},
       CASE WHEN (n-1)%{columns}={columns-1} THEN '2026-12-20'::timestamp END,
       CASE WHEN n%3<>0 THEN '2026-12-24 06:00'::timestamp + (n % 11)*interval '1 day' END,
       CASE WHEN n%4=1 THEN 3 WHEN n%7=0 THEN 4 ELSE 0 END,0,'',
       CASE WHEN n%3=2 THEN 0.6 ELSE 0 END,n,md5('astering-lab-{code}-'||n::text)::uuid::text,
       '2026-12-17','2026-12-23',{actor}
FROM generate_series(1,{size}) AS n;
UPDATE project_task_counters SET last_index={size} WHERE project_id={pid};
INSERT INTO task_buckets (task_id, project_view_id, bucket_id)
SELECT id,{vid},(ARRAY[{ids}])[1+((index-1)%{columns})] FROM tasks WHERE project_id={pid};
INSERT INTO task_positions (task_id,project_view_id,position)
SELECT t.id,v.id,t.index*65536.0 FROM tasks t JOIN project_views v USING(project_id)
WHERE t.project_id={pid};
INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
SELECT a.id,b.id,CASE WHEN a.index=1 THEN 'subtask' ELSE 'parenttask' END,{actor},'2026-12-17'
FROM tasks a JOIN tasks b USING(project_id)
WHERE a.project_id={pid} AND ((a.index=1 AND b.index BETWEEN 2 AND {101 if size>100 else 4})
 OR (b.index=1 AND a.index BETWEEN 2 AND {101 if size>100 else 4}));
""")
sql.append("COMMIT; ANALYZE;")
subprocess.run(compose + ["exec", "-T", "db", "psql", "-X", "-U", "lab",
   "-v", "ON_ERROR_STOP=1", "-q", "reference"], input="\n".join(sql), text=True, check=True)
