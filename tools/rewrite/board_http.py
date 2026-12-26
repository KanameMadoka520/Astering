"""Authenticated .81 <-> 3.0 checks on isolated fixtures. Never point at a user database."""
from concurrent.futures import ThreadPoolExecutor
from os import environ
from uuid import uuid4

import requests

base = "http://127.0.0.1:13457/api/v2"
assert environ['DATABASE_URL'].endswith('/candidate') and environ['LAB_PG']
nonce = uuid4().hex[:8]


def client(name, endpoint=base):
    session = requests.Session()
    session.trust_env = False
    r = session.post(endpoint + '/login', json=dict(username=name, password=environ['LAB_LOGIN']), timeout=10)
    r.raise_for_status()
    session.headers["Authorization"] = "Bearer " + r.json()["token"]
    return session


def call(path, body=None, method=None, auth=None, status=(200, 201)):
    verb = method or ("GET" if body is None else "POST")
    r = (auth or owner).request(verb, base + path, json=body, timeout=15, allow_redirects=False)
    assert r.status_code in status, (verb, path, r.status_code)
    assert r.headers.get('Cache-Control') == 'private, no-store'
    return r.json()


def replace(key, value):
    return [{"op": "replace", "path": "/" + key, "value": value}]


def board(key):
    p = next(p for p in projects if p['identifier'] == key)
    v = next(v for v in p['views'] if v['view_kind'] == 'kanban')
    return f"/projects/{p['id']}", v, f"/projects/{p['id']}/views/{v['id']}/buckets"


owner, reader, editor, visitor = map(client, ('mapper', 'reader', 'editor', 'visitor'))
projects = call('/projects?expand=permissions')['items']
p, view, b = board('SEA')
other, wrong, buckets = board('LINE')
bad = call(buckets)['items'][0]['id']
lanes = call(b + '/tasks?per_page=2')['items']
assert len(lanes[0]['tasks']) == 2
assert call(p, auth=reader)['max_permission'] == 0
assert call(p, auth=editor)['max_permission'] == 1
call(b + '/tasks', auth=visitor, status=(403,))
first = lanes[0]['id']
for who in (reader, visitor):
    call(p + '/tasks', dict(title='no write'), auth=who, status=(403,))
call(p + '/tasks', dict(title='misdirected', bucket_id=bad), status=(404,))
call(p + '/tasks', dict(title=' '), status=(400,))
print("read scopes, project boundaries and denied writes OK", flush=True)
test = call(p + '/tasks', dict(title='航迹 · ' + nonce, description='<p>抄录</p><script>1</script>',
                              buckets=[dict(id=first, project_view_id=view['id'])]), auth=editor)
assert 'script' not in test['description'] and test['buckets'][0]['id'] == first
tid = test['id']
card = f'/tasks/{tid}'
call(card, auth=visitor, status=(403,))
call(card, replace('title', '拒绝修改'), 'PATCH', reader, (403,))
call(card, [{"op": "test", "path": "/title", "value": "过期"}] + replace("title", "过期"), 'PATCH', editor, (409,))
assert call(card)['title'] == test['title']
assert call(card, replace('title', '复查 ' + nonce), 'PATCH')['title'].endswith(nonce)
assert call(card, replace('done', True), 'PATCH')['done']
assert not call(card, replace('done', False), 'PATCH')['done']
call(card + '/position', dict(project_view_id=wrong['id'], position=101), 'PUT', status=(404,))
assert call(card + '/position', dict(project_view_id=view['id'], position=1234.5), 'PUT')['position'] > 0
call(b + '/' + str(bad) + '/tasks', dict(task_id=tid), 'PUT', status=(404,))
call(buckets + '/' + str(bad) + '/tasks', dict(task_id=tid), 'PUT', status=(403,))
print("create, ownership isolation, sanitizing, optimistic patch, completion, position OK", flush=True)
slot = call(b, dict(title='复盘 ' + nonce, limit=1))['id']
dest = b + '/' + str(slot)
call(dest, dict(title="文档 " + nonce, limit=1), 'PUT')
call(dest + '/tasks', dict(task_id=tid), 'PUT', auth=editor)
res = call(p + '/tasks', dict(title='容量检查', bucket_id=slot), status=(412,))
assert res['code'] == 10004
assert next(l for l in call(b + '/tasks')['items'] if l['id'] == slot)['tasks'][0]['id'] == tid
# A stale anchor must roll back both the move and any change to done status.
call(b + '/' + str(first) + '/tasks', dict(task_id=tid, before_task_id=9223372036854), 'PUT', status=(409,))
assert next(l for l in call(b + '/tasks')['items'] if l['id'] == slot)['count'] == 1
before = lanes[0]['tasks'][0]['id']
target = b + '/' + str(first) + '/tasks'
req = dict(task_id=tid, before_task_id=before, from_bucket_id=slot)
call(target, req, 'PUT')
call(target, req, 'PUT', status=(409,))
assert [t['id'] for t in call(b + '/tasks')['items'][0]['tasks'][:2]] == [tid, before]
assert call(p, replace('is_favorite', True), 'PATCH')['is_favorite']
assert not call(p, auth=editor)['is_favorite']
assert not call(p, replace('is_favorite', False), 'PATCH')['is_favorite']
print("bucket edit, move, capacity, per-user favorites OK", flush=True)


def parallel(i):
    return call(p + '/tasks', dict(title=f'检验 {nonce}/{i}', bucket_id=first), auth=editor if i%2 else owner)


with ThreadPoolExecutor(max_workers=4) as threads:
    rows = list(threads.map(parallel, range(8)))
assert len({r['index'] for r in rows}) == len(rows)
print("8 simultaneous creations, distinct project indexes OK")
for code, count in (("ICE", 1000), ("ATLAS", 10000)):
    prefix, v, bucket = board(code)
    items = call(bucket + '/tasks?per_page=25')['items']
    assert sum(l['count'] for l in items) == count
    ids = {t['id'] for l in items for t in l['tasks']}
    assert len(ids) == len(items) * 25
    more = call(bucket[:-7] + f"tasks?filter=bucket_id%20%3D%20{items[0]['id']}&per_page=25&page=2")['items']
    assert len(more) == 25 and not any(t['id'] in ids for t in more)
    print(code, count, "card pagination OK")
