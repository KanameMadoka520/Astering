"""Preference writes and their effects on new, private .81 and Rust accounts."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from threading import Barrier
from urllib.parse import quote

import requests

from identity_contract import call, login, pair_servers, sql, user
from identity_timezones import catalog
from restore import lab, new

GENERAL = '/v2/user/settings/general'
LEGACY = '/v1/user/settings/general'
AVATAR = '/v2/user/settings/avatar/provider'
ZONES = '/v2/user/timezones'
OPS = 'application/json-patch+json'
MERGE = 'application/merge-patch+json'
JSON = 'application/json'


def send(base, token, method, data, status, *, path=GENERAL, media=JSON, error=None):
    headers = {'Content-Type': media, 'Origin': lab['ORIGIN'], 'X-Astering-Account-Intent': 'manage'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    with requests.Session() as client:
        client.trust_env = False
        raw = data if isinstance(data, bytes) else json.dumps(data).encode()
        reply = client.request(method, base+path, headers=headers, allow_redirects=False,
                               data=raw, timeout=12)
    assert reply.status_code == status, (method, path, status, reply.status_code)
    assert 'no-store' in reply.headers.get('Cache-Control', '')
    if error is not None:
        assert reply.json().get('code') == error, (method, path, error)
    if status == 304:
        assert not reply.content


def read(base, token):
    result = call(base, GENERAL, token=token).json()
    result.pop('$schema', None)
    return result


def across(servers, token, expected):
    for base in servers:
        assert read(base, token) == expected
        for path in ('/v1/user', '/v2/user'):
            profile = call(base, path, token=token).json()
            assert profile['settings'] == expected and profile['name'] == expected['name']


def snapshot(db, uid):
    # xmin detects even a rewrite that happened to store the same values.
    assert type(uid) is int and uid > 0
    return sql(db, f"""SELECT u.xmin, u.updated, u.is_admin, u.default_project_id,
        (SELECT count(*) FROM sessions WHERE user_id=u.id),
        (SELECT count(*) FROM user_tokens WHERE user_id=u.id),
        (SELECT count(*) FROM totp WHERE user_id=u.id)
        FROM users u WHERE u.id={uid}""")


def invalid(db, uid, servers, token, candidate):
    base = servers[0]
    before = read(base, token)
    version = snapshot(db, uid)
    fields = ['wrong', True, False, True, False, '10:00', 0, 5, 'en', 'GMT', {'new': 1}, None]
    for path, method, status, code in [(GENERAL, 'PUT', 422, None), (LEGACY, 'POST', 400, 2004)]:
        for bad in [[], fields[:6], fields, 12, 'text', True]:
            send(base, token, method, bad, status, path=path, error=code)
        for links in ['value', [], False, 7]:
            send(base, token, method, dict(before, name='lost', extra_settings_links=links),
                 status, path=path, error=code)
    for links in ['value', [], False, 7]:
        send(base, token, 'PATCH', dict(name='lost', extra_settings_links=links), 422)
    for method in ('PUT', 'PATCH'):
        for data in [b'', b'{', b'{"name":"lost"}{}']:
            send(base, token, method, data, 400 if method == 'PUT' else 422)
        send(base, token, method, None, 422)
        for values in [dict(week_start=-1), dict(week_start=7), dict(week_start='3'),
                       dict(email_reminders_enabled=[]), dict(is_admin=True), dict(user_id=uid+1)]:
            data = dict(before, **values) if method == 'PUT' else values
            send(base, token, method, dict(data, name='lost'), 422)
        send(base, token, method, dict(before, timezone='Not/AZone', name='lost'), 400, error=1025)
        for clock in ('24:00', '23:60', '9:9'):
            send(base, token, method, dict(before, overdue_tasks_reminders_time=clock), 422, error=2002)
        send(base, token, method, before, 415, media='text/plain')
        send(base, token, method, dict(before, frontend_settings={'s': 'x'*(1024*1024)}), 413)
    op = dict(op='replace', path='/name', value='lost')
    for bad, media in [([op], MERGE), ({'name': 'lost'}, OPS), (1, MERGE),
                       ([dict(op='replace', path='/name')], OPS),
                       ([op, dict(op='test', path='/week_start', value=10)], OPS)]:
        send(base, token, 'PATCH', bad, 422, media=media)
    send(base, token, 'PATCH', {'name': before['name']}, 304)
    if candidate:
        send(base, token, 'PATCH', [op]*65, 422, media=OPS)
        send(base, token, 'PATCH', [dict(op='copy', path='/frontend_settings/link',
                                        **{'from': '/extra_settings_links'})], 422, media=OPS)
        for key in ('name', 'week_start'):
            send(base, token, 'PUT', dict(before, **{key: None}), 422)
        for method in ('PUT', 'PATCH'):
            send(base, token, method, dict(before, language='雪'*51), 422)
    across(servers, token, before)
    assert snapshot(db, uid) == version
    print('PASS invalid shapes, media type, 1 MiB limit, clocks, zones and failed edits leave the row unchanged')


def replacement(db, uid, servers, token):
    base = servers[0]
    before = read(base, token)
    body = dict(before, name='偏好校准', language='雪'*50, timezone='Asia/Shanghai', week_start=6,
                email_reminders_enabled=False, overdue_tasks_reminders_enabled=True,
                overdue_tasks_reminders_time='23:59', discoverable_by_name=False,
                discoverable_by_email=False, frontend_settings={'board': {'size': 3, 'hide': False},
                                                                'list': [1, 2], 'draft': 'x'*22000})
    send(base, token, 'PUT', dict(body, extra_settings_links={'forged': 'local'}), 200)
    across(servers, token, body)
    send(base, token, 'PATCH', dict(frontend_settings={'board': {'hide': None, 'show': True},
                                                      'list': [3]}), 200, media=MERGE)
    body['frontend_settings']['board'] = {'size': 3, 'show': True}
    body['frontend_settings']['list'] = [3]
    operations = [dict(op='test', path='/week_start', value=6),
                  dict(op='replace', path='/week_start', value=0),
                  dict(op='add', path='/frontend_settings/list/-', value=8)]
    send(base, token, 'PATCH', operations, 200, media=OPS)
    body['week_start'] = 0
    body['frontend_settings']['list'].append(8)
    across(servers, token, body)
    for value in [False, 'text', 3, [0, '文字'], None, {'nul\0key': ['\0']}, {'saved': True}]:
        body.update(frontend_settings=value, overdue_tasks_reminders_time='00:00')
        send(base, token, 'PUT', body, 200)
        across(servers, token, body)
        assert type(uid) is int and uid > 0
        stored = sql(db, f"SELECT coalesce(frontend_settings::text,'null') FROM users WHERE id={uid}")
        assert json.loads(stored) == value
    body.update(language='zh-CN', week_start=1, overdue_tasks_reminders_time='9:00')
    send(base, token, 'POST', body, 200, path=LEGACY)
    across(servers, token, body)
    print('PASS v1/v2 replacement, nested merge and JSON Patch, arbitrary frontend JSON and provider ownership')


def discover(base, token, uid, other):
    profile = call(base, '/v2/user', token=token).json()
    path = '/v2/avatar/' + profile['username'] + '?size=64'
    send(base, token, 'PUT', {'avatar_provider': 'initials'}, 200, path=AVATAR)

    def shown(term):
        matches = call(base, '/v2/users?q='+quote(term), token=other).json()['items']
        assert all(not row.get('email') for row in matches)
        return any(row['id'] == uid for row in matches)

    def avatar():
        with requests.Session() as client:
            client.trust_env = False
            response = client.get(base+path, headers={'Authorization': 'Bearer '+other},
                                  allow_redirects=False, timeout=10)
        assert response.status_code == 200 and response.content
        return response.headers['ETag'], response.content

    send(base, token, 'PATCH', dict(name='Falcon Ridge'), 200)
    first = avatar()
    assert not shown('Falcon') and not shown(profile['email'])
    send(base, token, 'PATCH', dict(discoverable_by_name=True), 200)
    assert shown('Falcon') and not shown(profile['email'])
    send(base, token, 'PATCH', dict(discoverable_by_name=False, discoverable_by_email=True), 200)
    assert not shown('Falcon') and shown(profile['email'])
    assert avatar() == first
    send(base, token, 'PATCH', dict(name='Blue Bird', discoverable_by_email=False), 200)
    changed = avatar()
    assert changed[0] != first[0] and changed[1] != first[1]
    assert not shown('Blue') and not shown(profile['email'])
    print('PASS independent account search controls, redacted directory and initials avatar invalidation')


def projects(servers, token, other, username):
    base = servers[0]
    def create(actor):
        return call(base, '/v2/projects', token=actor, data={'title': '校准项目'}, code=201).json()['id']

    shared = create(other)
    root = f'/v2/projects/{shared}/users'
    member = root+'/'+username
    denied = {'default_project_id': shared, 'name': 'lost'}
    original = read(base, token)
    send(base, token, 'PATCH', denied, 400, error=3017)
    call(base, root, token=other, data={'username': username, 'permission': 0}, code=201)
    send(base, token, 'PUT', dict(original, **denied), 400, error=3017)
    across(servers, token, original)
    call(base, member, method='DELETE', token=other, code=204)
    call(base, root, token=other, data={'username': username, 'permission': 1}, code=201)
    send(base, token, 'PATCH', {'default_project_id': shared}, 200)
    call(base, member, method='DELETE', token=other, code=204)
    send(base, token, 'PATCH', {'week_start': 4}, 200)
    kept = dict(original, week_start=4, default_project_id=shared)
    across(servers, token, kept)
    send(base, token, 'PATCH', {'default_project_id': 0}, 200)
    send(base, token, 'PATCH', denied, 400, error=3017)
    own = create(token)
    send(base, token, 'PATCH', {'default_project_id': own}, 200)
    archive = [dict(op='replace', path='/is_archived', value=True)]
    route = f'/v2/projects/{own}'
    send(base, token, 'PATCH', archive, 412, path=route, media=OPS, error=3013)
    assert not call(base, route, token=token).json()['is_archived']
    send(base, token, 'PATCH', {'default_project_id': 0}, 200)
    send(base, token, 'PATCH', archive, 200, path=route, media=OPS)
    send(base, token, 'PATCH', {'default_project_id': own}, 400, error=3017)
    across(servers, token, dict(kept, default_project_id=0))
    print('PASS private/read-only/editor/revoked/archived defaults and owner archive protection')


def named_identity(db, uid, base, token):
    # Reject positional records before the request can create an identity,
    # touch a local proof, issue a session or change an account setting.
    version = snapshot(db, uid)
    actions = ['/v2/login', '/v2/register', '/v2/user/confirm',
               '/v2/user/password', '/v2/user/password/token', '/v2/user/password/reset',
               '/v2/user/deletion/request', '/v2/user/deletion/cancel', '/v2/user/deletion/confirm',
               '/v2/user/settings/totp/enroll', '/v2/user/settings/totp/enable',
               '/v2/user/settings/totp/disable', '/v2/invite-links/check',
               '/v2/user/account-sessions/switch', '/v2/user/account-sessions/forget',
               '/v2/shares/fixture/auth']
    for path in actions:
        send(base, token, 'POST', ['unnamed'], 422, path=path)
    send(base, token, 'POST', ['unnamed'], 400, path='/v1/login')
    # Both v1 settings routes classify a positional body as Invalid Model.
    legacy_actions = ['/v1/user/settings/avatar', '/v1/user/settings/email']
    for path in legacy_actions:
        send(base, token, 'POST', ['unnamed'], 400, path=path, error=2004)
    for path in [AVATAR, '/v2/user/settings/email']:
        send(base, token, 'PUT', ['unnamed'], 422, path=path)
    assert snapshot(db, uid) == version
    print('PASS positional JSON rejected on', len(actions)+len(legacy_actions)+3, 'related v1/v2 entry points')


def restricted(db, uid, base, token):
    key = call(base, '/v2/tokens', token=token, code=201, data={
        'permissions': {'other': ['user']}, 'title': 'profile read only',
        'expires_at': (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()}).json()
    assert call(base, '/v2/user', token=key['token']).json()['id'] == uid
    before = read(base, token)
    version = snapshot(db, uid)
    for denied in [None, key['token']]:
        for path in (GENERAL, ZONES):
            call(base, path, token=denied, code=401)
        for method in ('PUT', 'PATCH'):
            send(base, denied, method, dict(before, name='lost'), 401)
            send(base, denied, method, ['invalid'], 401)
    assert read(base, token) == before and snapshot(db, uid) == version
    call(base, '/v2/tokens/'+str(key['id']), token=token, method='DELETE', code=204)
    call(base, '/v2/logout', token=token, data={})
    after = snapshot(db, uid)
    for path in (GENERAL, ZONES):
        call(base, path, token=token, code=401)
    for method in ('PUT', 'PATCH'):
        send(base, token, method, dict(before, name='lost'), 401)
    assert snapshot(db, uid) == after
    print('PASS anonymous, profile-only key and signed-out session denied reads and writes')


def parallel(servers, node, token):
    base = servers[0]
    expected = read(base, token)
    with ThreadPoolExecutor(max_workers=2) as pool:
        for iteration in range(6):
            gate = Barrier(2)

            def save(origin, name):
                gate.wait(timeout=8)
                send(origin, token, 'PATCH', {'frontend_settings': {'board': {name: iteration}}}, 200)

            jobs = [pool.submit(save, origin, name) for origin, name in [(base, 'left'), (node, 'right')]]
            for job in jobs:
                job.result()
            expected['frontend_settings']['board'] = dict(left=iteration, right=iteration)
            across((*servers, node), token, expected)
    print('PASS six simultaneous nested PATCH pairs across two Rust processes, both keys persist')


def main():
    with pair_servers() as (db, files, legacy, rust):
        for candidate, source, peer in [(False, legacy, rust), (True, rust, legacy)]:
            uid, account = user(source)
            other_id, other_account = user(source)
            token, _ = login(source, account)
            other, _ = login(source, other_account)
            assert uid != other_id
            servers = (source, peer)
            untouched = read(source, other)
            if not candidate:
                catalog(db, legacy, rust, token)
            replacement(db, uid, servers, token)
            invalid(db, uid, servers, token, candidate)
            discover(source, token, uid, other)
            projects(servers, token, other, account['username'])
            if candidate:
                named_identity(db, uid, source, token)
                with new(db, files) as node:
                    parallel(servers, node, token)
            restricted(db, uid, source, token)
            across(servers, other, untouched)
            print('PASS isolated .81 and Rust accounts remain independent')


if __name__ == '__main__':
    main()
