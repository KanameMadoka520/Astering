"""Private saved board authorization across .81 and Rust in fresh lab databases."""
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import tempfile

import requests

from verify_roundtrip import api, database, dump, new, old, restore, verify_lab


def check(base, legacy):
    call, (_, _, stranger) = api(base)
    project = call('/projects', {'title': '专案'}, status=201)['id']
    task = call(f'/projects/{project}/tasks', {'title': '脚本甲'}, status=201)['id']
    excluded = call(f'/projects/{project}/tasks', {'title': '排除条目'}, status=201)['id']
    item = call('/filters', {'title': '跨项目筛选', 'filters': {'s': '脚本甲'}}, status=201)
    project_id = -1 - item['id']
    board = call(f'/projects/{project_id}')
    view = next(v for v in board['views'] if v['view_kind'] == 'kanban')['id']
    path = f'/projects/{project_id}/views/{view}/buckets'
    grants = ['views_buckets', 'views_buckets_create', 'views_buckets_tasks',
              'views_buckets_tasks_update']

    def scoped(operations, **params):
        auth = call('/tokens', {'title': 'Private board test',
                                'permissions': {'projects': operations},
                                'expires_at': (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()},
                    status=201, **params)
        client = requests.Session()
        client.trust_env = False
        client.headers['Authorization'] = 'Bearer ' + auth['token']
        return client

    owner = scoped(grants)
    foreign = scoped(grants, who=stranger)
    limited = scoped(['views_buckets'])
    for actor in [stranger, foreign]:
        call(path, who=actor, status=403)
        call(path + '/tasks', who=actor, status=403)
        call(path, {'title': 'denied'}, who=actor, status=403)
    call(path, who=owner)
    call(path + '/tasks', who=owner)
    call(path, who=limited)
    call(path, {'title': 'denied'}, who=limited, status=401)
    lane = call(path, {'title': '报告'}, status=201, who=owner)['id']
    other = call(path, {'title': '审查'}, status=201)['id']
    to = f'{path}/{lane}/tasks'
    for actor, code in [(stranger, 403), (foreign, 403), (limited, 401)]:
        call(to, {'task_id': task}, method='PUT', who=actor, status=code)

    for tid, target, auth in [(excluded, lane, {}), (task, lane, {'who': owner}), (task, other, {})]:
        # .81 mistakenly tries to lock a private filter ID as a real project.
        # The Rust transaction locks the real project, then the private filter.
        status = 409 if legacy else (200 if tid == task else 403)
        result = call(f'{path}/{target}/tasks', {'task_id': tid}, method='PUT', status=status, **auth)
        if legacy:
            assert result['code'] == 20250
        elif status == 200:
            assert result['task_id'] == task and result['bucket_id'] == target
            assert result['task']['project_id'] == project
            assert result['bucket']['count'] == 1
    print('private boards: owner, scoped key, insufficient scope, foreign human and foreign key verified')
    print('.81 lock conflict 409/20250' if legacy else 'Rust authorized moves 200, filtered-out task 403')


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory(prefix='astering-test-') as work:
        root = Path(work)
        archive = root / 'dump'
        fingerprint = dump('reference', archive)
        for app in [old, new]:
            with database('b') as db:
                restore(db, archive, fingerprint)
                files = root / app.__name__
                files.mkdir()
                with app(db, files) as base:
                    check(base, app is old)


if __name__ == '__main__':
    main()
