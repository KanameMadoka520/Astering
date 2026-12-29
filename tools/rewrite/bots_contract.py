"""Owner isolation, pagination and lifecycle of synthetic .81 bot accounts."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier
from urllib.parse import urlencode
from uuid import uuid4

import requests

from identity_contract import call, login, normalized, pair_servers, sql, user
from restore import lab, new

BOTS = '/v2/user/bots'
KEYS = '/v2/tokens'
USER = '/v2/user'
MERGE = 'application/merge-patch+json'
OPS = 'application/json-patch+json'
FIELDS = {'id', 'username', 'name', 'status', 'created', 'updated', 'bot_owner_id'}


def fresh():
    return 'bot-' + uuid4().hex[:15]


def request(host, token, path, method='GET', body=None, code=200, *, error=None,
            media='application/json', match=None, none=None):
    headers = {'Origin': lab['ORIGIN'], 'Content-Type': media}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if match:
        headers['If-Match'] = match
    if none:
        headers['If-None-Match'] = none
    with requests.Session() as client:
        client.trust_env = False
        reply = client.request(method, host+path, headers=headers, json=body,
                               allow_redirects=False, timeout=12)
    if code is not None:
        assert reply.status_code == code, (path, method, code, reply.status_code)
    if error is not None:
        assert reply.json().get('code') == error, (path, method, error)
    assert 'no-store' in reply.headers.get('Cache-Control', '')
    if reply.status_code in (204, 304):
        assert not reply.content
    return reply


def defaults(db, bid):
    assert type(bid) is int and bid > 0
    return sql(db, f"""SELECT issuer,avatar_provider,avatar_file_id,overdue_tasks_reminders_time,
        default_project_id,week_start,timezone,language FROM users
        WHERE id={bid} AND status=0 AND bot_owner_id>0 AND password='' AND email=''
        AND NOT is_admin AND NOT email_reminders_enabled AND NOT discoverable_by_name
        AND NOT discoverable_by_email AND NOT overdue_tasks_reminders_enabled
        AND NOT EXISTS(SELECT FROM sessions WHERE user_id={bid})
        AND NOT EXISTS(SELECT FROM totp WHERE user_id={bid})""")


def version(db, bid):
    assert type(bid) is int and bid > 0
    return sql(db, f"SELECT xmin FROM users WHERE id={bid}")


def detail(servers, token, expected):
    path = BOTS+'/'+str(expected['id'])
    replies = [request(host, token, path) for host in servers]
    a, b = map(normalized, replies)
    assert a == b and set(a) == FIELDS | {'$schema', 'max_permission'}
    assert a['max_permission'] == 0
    for field in ('id', 'username', 'status', 'bot_owner_id', 'name'):
        assert a[field] == expected[field], field
    for host, reply in zip(servers, replies):
        request(host, token, path, none=reply.headers['ETag'], code=304)
    return replies[0]


def denied(hosts, path, tag, outsider, admin, key):
    # The administrator is a separate synthetic account with no ownership.
    for host in hosts:
        for actor, code, error in [(None, 401, None), (key, 401, None),
                                   (outsider, 404, 1005), (admin, 404, 1005)]:
            if code == 401:
                request(host, actor, BOTS, code=401)
                request(host, actor, BOTS, 'POST', dict(username=fresh()), 401)
            for verb in ('GET', 'PATCH', 'PUT', 'DELETE'):
                body = dict(status=2) if verb in ('PATCH', 'PUT') else None
                request(host, actor, path, verb, body, code, error=error, none=tag)
    print('PASS owner visibility before validators, including an administrator, anonymous and bot key')


def invalid(db, host, token, bot, candidate):
    uid, bid = bot['bot_owner_id'], bot['id']
    path = BOTS+'/'+str(bid)
    row = version(db, bid)
    count = f"SELECT count(*) FROM users WHERE bot_owner_id={uid}"
    assert sql(db, count) == '1'
    long_name = fresh()+'雪'*77+'x'
    assert len(long_name.encode()) == 251
    for data in [[fresh(), 'positional', 0], dict(username=fresh(), bogus=True),
                 dict(username=fresh(), issuer='remote'), dict(username=fresh(), status=1),
                 dict(username=fresh(), status=True), dict(username=fresh(), status='0')]:
        request(host, token, BOTS, 'POST', data, 422)
    request(host, token, BOTS, 'POST', dict(username=long_name), 422, error=2002)
    request(host, token, BOTS, 'POST', dict(username='other'), 400, error=1034)
    request(host, token, BOTS, 'POST', dict(username='bot- space'), 412, error=1022)
    for data in [[fresh(), 'positional', 0], dict(name='lost'), dict(name='lost', status=None),
                 *[dict(name='lost', status=s) for s in (-1, 1, 3, True, '2')]]:
        request(host, token, path, 'PUT', data, 422)
    for field in ('bogus', 'issuer', 'password', 'is_admin'):
        request(host, token, path, 'PUT', dict(name='lost', status=0, **{field: True}), 422)
    request(host, token, path, 'PUT', dict(username=long_name, status=0), 422, error=2002)
    request(host, token, path, 'PATCH', dict(name='lost', bogus=True), 422, media=MERGE)
    request(host, token, path, 'PATCH', dict(name='lost', status=None), 422, media=MERGE)
    ops = [dict(op='replace', path='/name', value='lost'),
           dict(op='test', path='/status', value=2)]
    request(host, token, path, 'PATCH', ops, 409 if candidate else 422, media=OPS)
    if candidate:
        for field in ('id', 'bot_owner_id', 'email', 'max_permission', 'is_admin'):
            request(host, token, path, 'PATCH', dict(name='lost', **{field: 1}), 422)
            copy = {'op': 'copy', 'from': '/'+field, 'path': '/name'}
            request(host, token, path, 'PATCH', [copy], 422, media=OPS)
    for patch in ({}, dict(name=bot['name']), dict(status=0), dict(username=bot['username'])):
        request(host, token, path, 'PATCH', patch, 304, media=MERGE)
    request(host, token, path, 'PATCH', [dict(op='test', path='/status', value=0)], 304, media=OPS)
    assert sql(db, count) == '1' and row == version(db, bid)
    print('PASS bad shapes, 251 bytes, missing or invalid status, failed test and no-op leave xmin intact')


def projection(host, sid, expected):
    row = call(host, USER, token=sid, code=200 if expected else 401)
    if expected:
        data = row.json()
        assert data['id'] == expected['id']
        assert data['username'] == expected['username'] and data['name'] == expected['name']


def lifecycle(db, servers, actor, outsider, admin, candidate):
    host, peer = servers
    uid, token = actor
    assert request(host, token, BOTS).json()['items'] == []
    username = fresh()+'雪'*77
    assert len(username.encode()) == 250
    body = dict(username=username, name='值班助手', status=2, id=uid, bot_owner_id=uid+1,
                email='unused@example.test')
    if candidate:
        body.update(password=uuid4().hex, is_admin=True)
    bot = request(host, token, BOTS, 'POST', body, 201).json()
    bid = bot['id']
    path = BOTS+'/'+str(bid)
    assert set(bot) == FIELDS and bot['username'] == username and bot['name'] == body['name']
    assert bid != uid and bot['bot_owner_id'] == uid and bot['status'] == 0
    config = defaults(db, bid)
    assert config.startswith('local|')
    first = detail(servers, token, bot)
    tag = first.headers['ETag']
    rust = host if candidate else peer
    rust_before = request(rust, token, path).headers['ETag']
    invalid(db, host, token, bot, candidate)
    assert detail(servers, token, bot).headers['ETag'] == tag
    key = call(host, KEYS, token=token, code=201, data={
        'owner_id': bid, 'title': 'Synthetic agent', 'permissions': {'other': ['user']},
        'expires_at': (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()}).json()['token']
    for reader in servers:
        projection(reader, key, bot)
    denied(servers, path, tag, outsider, admin, key)
    ops = [dict(op='test', path='/status', value=0), dict(op='replace', path='/status', value=2),
           {'op': 'copy', 'from': '/username', 'path': '/name'},
           {'op': 'move', 'from': '/name', 'path': '/username'},
           dict(op='add', path='/name', value='temporary'), dict(op='remove', path='/name'),
           dict(op='add', path='/name', value='暂停')]
    request(host, token, path, 'PATCH', ops, media=OPS)
    bot.update(name='暂停', status=2)
    echo = detail(servers, token, bot)
    # .81 generates a tag from (updated, permission) only. If the legacy
    # timestamp did not advance, its unchanged tag cannot validate a new
    # representation. Always require the Rust read to return the new body,
    # including when the preceding write was performed by .81.
    changed = request(rust, token, path, none=rust_before)
    assert changed.headers['ETag'] != rust_before
    assert changed.json()['name'] == bot['name'] and changed.json()['status'] == 2
    if echo.headers['ETag'] == tag:
        assert not candidate and first.json()['updated'] == echo.json()['updated']
        request(host, token, path, none=tag, code=304)
        print('OBSERVED .81 reused a validator while the bot name and status changed')
    for reader in servers:
        projection(reader, key, None)
    request(peer, token, path, 'PATCH', dict(name='待恢复'), media=MERGE)
    bot.update(name='待恢复')
    echo = detail(servers, token, bot)
    for reader in servers:
        projection(reader, key, None)
    bot.update(username=fresh(), name='已恢复', status=0)
    body = dict(echo.json(), username=bot['username'], name=bot['name'], status=0,
                id=uid, bot_owner_id=uid+1)
    request(host, token, path, 'PUT', body)
    detail(servers, token, bot)
    for reader in servers:
        projection(reader, key, bot)
    request(peer, token, path, 'DELETE', code=204)
    for reader in servers:
        request(reader, token, path, code=404, error=1005)
        projection(reader, key, None)
    assert not version(db, bid) and sql(db, f'SELECT count(*) FROM api_tokens WHERE owner_id={bid}') == '0'
    print('PASS 250 UTF-8 bytes, defaults, six JSON operations, cross-writer merge, suspension and retirement')
    return config


def retained(db, servers, actor):
    host, _ = servers
    _, token = actor
    bot = request(host, token, BOTS, 'POST', dict(username=fresh()), 201).json()
    bid = bot['id']
    path = BOTS+'/'+str(bid)
    assert type(bid) is int and bid > 0
    # Reproduce an account accepted by the older Rust validator. Change
    # only a fixture created in this temporary database.
    bot['username'] = fresh()+'雪'*77+'x'
    sql(db, f"""UPDATE users SET username='{bot["username"]}' WHERE id={bid}""")
    detail(servers, token, bot)
    request(host, token, path, 'PATCH', dict(status=2))
    bot['status'] = 2
    echo = detail(servers, token, bot).json()
    request(host, token, path, 'PUT', dict(echo, name='保留'))
    bot['name'] = '保留'
    detail(servers, token, bot)
    request(host, token, path, 'DELETE', code=204)
    assert not version(db, bid)
    print('PASS retained 251-byte identity remains readable, editable, suspendable and removable')


def same_timestamp(db, legacy, rust, actor):
    """Reproduce a second-precision update deterministically in the isolated database."""
    uid, token = actor
    bot = request(legacy, token, BOTS, 'POST', dict(username=fresh(), name='原记录'), 201).json()
    bid = bot['id']
    assert type(bid) is int and bid > 0 and type(uid) is int and uid > 0
    path = BOTS + '/' + str(bid)
    before = [request(host, token, path) for host in (legacy, rust)]
    sql(db, f"UPDATE users SET name='新记录',status=2 WHERE id={bid} AND bot_owner_id={uid}")
    bot.update(name='新记录', status=2)
    current = detail((legacy, rust), token, bot)
    old, tag = (reply.headers['ETag'] for reply in before)
    assert current.json()['updated'] == before[0].json()['updated'] and current.headers['ETag'] == old
    request(legacy, token, path, none=old, code=304)
    fresh_read = request(rust, token, path, none=tag)
    assert fresh_read.headers['ETag'] != tag
    assert normalized(fresh_read) == normalized(current)
    snapshot = version(db, bid)
    request(rust, token, path, 'PATCH', dict(name='过期写入'), code=412, match=tag)
    request(rust, token, path, 'DELETE', code=412, match=tag)
    assert version(db, bid) == snapshot
    request(rust, token, path, 'DELETE', code=204, match=fresh_read.headers['ETag'])
    assert not version(db, bid)
    print('PASS same timestamp: .81 reports 304, Rust reads the new state and rejects stale writes')


def race(db, files, legacy, rust, left, right):
    with new(db, files) as node, ThreadPoolExecutor(max_workers=2) as pool:
        def together(first, second):
            ready = Barrier(2)

            def issue(host, args):
                ready.wait(timeout=8)
                return request(host, *args[0], code=None, **args[1])

            jobs = [pool.submit(issue, origin, args) for origin, args in [(rust, first), (node, second)]]
            return [job.result() for job in jobs]

        username = fresh()
        actors = [left[1], right[1]]
        replies = together(*[((sid, BOTS, 'POST', dict(username=username)), {}) for sid in actors])
        assert sorted(r.status_code for r in replies) == [201, 400]
        winner = next(i for i, reply in enumerate(replies) if reply.status_code == 201)
        assert replies[1-winner].json()['code'] == 1001
        token = actors[winner]
        bot = replies[winner].json()
        assert bot['bot_owner_id'] == (left, right)[winner][0]
        path = BOTS+'/'+str(bot['id'])
        for index in range(6):
            tag = detail((rust, legacy), token, bot).headers['ETag']
            assert request(node, token, path).headers['ETag'] == tag
            request(rust, token, path, none='W/'+tag, code=304)
            request(rust, token, path, match='W/'+tag, code=412)
            edits = [dict(name=f'first-{index}', status=0), dict(name=f'second-{index}')]
            replies = together(*[((token, path, verb, edit), dict(match=tag))
                                 for verb, edit in zip(('PUT', 'PATCH'), edits)])
            assert sorted(r.status_code for r in replies) == [200, 412]
            for reply, edit in zip(replies, edits):
                if reply.status_code == 200:
                    bot.update(edit)
            current = detail((node, legacy), token, bot).headers['ETag']
            assert current != tag and request(rust, token, path, none=tag).headers['ETag'] == current
            before = version(db, bot['id'])
            for verb in ('PUT', 'PATCH', 'DELETE'):
                body = dict(status=2) if verb != 'DELETE' else None
                request(node, token, path, verb, body, 412, match=tag)
            assert before == version(db, bot['id'])
        request(node, token, path, 'DELETE', code=204, match=current)
        for reader in (legacy, rust):
            request(reader, token, path, code=404, error=1005)
        print('PASS two Rust processes: one duplicate refused, six simultaneous If-Match pairs and stale deletes')


def scale(db, servers, actors, admin):
    # Generate only the pagination fixture in SQL. Real POST behavior is
    # exercised separately by both servers and the concurrent creation test.
    owned = []
    for uid, token in actors:
        prefix = fresh()
        ids = sql(db, f"""WITH seeded AS (
            INSERT INTO users (username,name,bot_owner_id,status,created,updated)
            SELECT '{prefix}-'||n, CASE WHEN n%100=0 THEN '轮值%_' ELSE '助理' END,
              {uid}, CASE WHEN n%7=0 THEN 2 ELSE 0 END, now(), now()
            FROM generate_series(1,1001) AS n ORDER BY n RETURNING id)
            SELECT id FROM seeded ORDER BY id""")
        owned.append((uid, token, prefix, [int(i) for i in ids.splitlines()]))
    legacy, rust = servers
    assert not set(owned[0][3]).intersection(owned[1][3])
    for uid, token, prefix, ids in owned:
        assert len(ids) == 1001

        def page(number, size, expected, term=''):
            query = urlencode(dict(page=number, per_page=size, q=term))
            replies = [request(host, token, BOTS+'?'+query) for host in servers]
            a, b = map(normalized, replies)
            assert a == b
            limit = min(50, size)
            assert a['page'] == number and a['per_page'] == limit and a['total'] == len(expected)
            assert a['total_pages'] == (len(expected)+limit-1)//limit
            assert all(set(row) == FIELDS and row['bot_owner_id'] == uid for row in a['items'])
            assert [r['id'] for r in a['items']] == expected[(number-1)*limit:number*limit]
            return a['items']

        rows = [row for i in range(1, 29) for row in page(i, 37, ids)]
        assert [row['id'] for row in rows] == ids
        for n, row in enumerate(rows, start=1):
            assert row['username'] == prefix+'-'+str(n)
            assert row['status'] == (2 if n % 7 == 0 else 0)
        page(29, 37, ids)
        page(1, 600, ids)
        page(1, 37, ids[99::100], '轮值')
        page(1, 37, [ids[-1]], prefix+'-1001')
        page(1, 37, [], prefix.upper())
        for host in servers:
            for query in ('page=0', 'page=-1', 'per_page=0'):
                request(host, token, BOTS+'?'+query, code=422)
        for term in ('%', '_'):
            path = BOTS+'?'+urlencode(dict(q=term))
            assert request(legacy, token, path).json()['total'] == len(ids)
            assert [r['id'] for r in request(rust, token, path).json()['items']] == ids[99::100]
    for host in servers:
        assert request(host, admin, BOTS).json()['total'] == 0
    print('PASS 2,002 synthetic rows, 28 pages per owner and server, capped size, filters and literal wildcards')


def main():
    with pair_servers() as (db, files, legacy, rust):
        def register(host, admin=False):
            uid, data = user(host)
            assert type(uid) is int and uid > 0
            if admin:
                sql(db, f'UPDATE users SET is_admin=true WHERE id={uid}')
            token, _ = login(host, data)
            assert bool(call(host, USER, token=token).json().get('is_admin')) == admin
            return uid, token

        left = register(legacy)
        right = register(rust)
        _, admin = register(rust, admin=True)
        a = lifecycle(db, (legacy, rust), left, right[1], admin, False)
        b = lifecycle(db, (rust, legacy), right, left[1], admin, True)
        assert a == b
        print('PASS database defaults agree, including reminders, discovery, language and avatar')
        retained(db, (rust, legacy), right)
        same_timestamp(db, legacy, rust, right)
        race(db, files, legacy, rust, left, right)
        scale(db, (legacy, rust), (left, right), admin)


if __name__ == '__main__':
    main()
