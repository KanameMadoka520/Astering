"""Verify column creation and recovery with real API replies in disposable applications."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from restore import ROOT, verify_lab
from roundtrip import clients


def prepare(origin):
    req, owner, other = clients(origin + '/api', ('reader', 'editor'))
    with owner, other:
        project = req('/projects', {'title': 'Column recovery rehearsal'}, status=201)['id']
        views = req(f'/projects/{project}')['views']
        view = next(row for row in views if row['view_kind'] == 'kanban')
        list_view = next(row for row in views if row['view_kind'] == 'list')
        req(f'/projects/{project}/tasks', {
            'title': 'Initial card', 'bucket_id': view['default_bucket_id'],
        }, status=201)
        shared = req('/projects', {'title': 'Shared column recovery'}, who=other, status=201)['id']
        shared_view = next(row for row in req(f'/projects/{shared}', who=other)['views'] if row['view_kind'] == 'kanban')
        req(f'/projects/{shared}/users', {'username': 'reader', 'permission': 1}, who=other, status=201)
        req(f'/projects/{shared}/tasks', {
            'title': 'Shared recovery card', 'bucket_id': shared_view['default_bucket_id'],
        }, who=other, status=201)
    return {'project': project, 'view': view['id'], 'list_view': list_view['id'],
            'shared': shared, 'shared_view': shared_view['id']}


def prepare_lifecycle(origin):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        def board(label):
            project = req('/projects', {'title': f'Column lifecycle {label}'}, status=201)['id']
            view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
            columns = f'/projects/{project}/views/{view["id"]}/buckets'
            lanes = req(columns)['items']
            while len(lanes) < 5:
                lanes.append(req(columns, {'title': f'Initial lane {len(lanes) + 1}'}, status=201))
            assert len(lanes) == 5
            first = view['default_bucket_id']
            req(f'/projects/{project}/tasks/bulk', {'tasks': [
                {'title': f'First lane entry {i:02}', 'bucket_id': first} for i in range(1, 32)
            ]}, status=201)
            req(f'/projects/{project}/users', {'username': 'editor', 'permission': 0}, status=201)
            return {'project': project, 'view': view['id'], 'first': first}

        return {'1440': board('desktop'), '390': board('phone')}


def prepare_mobile_distance(origin, width):
    req, owner = clients(origin + '/api', ('reader',))
    column = '第三阶段：整理全部研究资料、逐项核对并完成可以对外分享的最终成果'
    title = '核对项目交付资料：确保中文长标题与最后一部分的重要信息也能完整阅读，不能只显示开头'
    lang = 'zh-CN' if width == 320 else 'en'
    with owner:
        updated = owner.patch(origin + '/api/v2/user/settings/general', json={'language': lang},
                              headers={'Content-Type': 'application/merge-patch+json'}, timeout=10)
        assert updated.status_code in (200, 204, 304)
        project = req('/projects', {'title': f'Mobile collaboration board {width}'}, status=201)['id']
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        path = f'/projects/{project}/views/{view["id"]}/buckets'
        lanes = req(path)['items']
        while len(lanes) < 6:
            lanes.append(req(path, {'title': f'Lane {len(lanes) + 1}'}, status=201))
        req(f'/projects/{project}/users', {'username': 'editor', 'permission': 0}, status=201)
        names = (column, 'Next', 'Review', 'Waiting', 'Later', 'Final')
        for order, (lane, name) in enumerate(zip(lanes, names, strict=True), 1):
            req(f'{path}/{lane["id"]}', {'title': name, 'position': order * 100, 'limit': 0}, method='PUT')
        first, second, third, sixth = (lanes[index]['id'] for index in (0, 1, 2, 5))
        assert first == view['default_bucket_id'] and sixth != view['done_bucket_id']
        titles = [title] + [f'Task {index:02d}' for index in range(2, 32)]
        tasks = req(f'/projects/{project}/tasks/bulk', {'tasks': [
            {'title': name, 'bucket_id': first} for name in titles
        ]}, status=201)['tasks']
        task = next(item['id'] for item in tasks if item['title'] == title)
    return {str(width): {'project': project, 'view': view['id'], 'first': first, 'second': second,
                         'third': third, 'sixth': sixth, 'task': task, 'title': title, 'column': column}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('web', type=Path)
    parser.add_argument('--version', choices=('legacy', 'candidate', 'both'), default='both')
    parser.add_argument('--observe', action='store_true')
    parser.add_argument('--case', choices=('creation', 'lifecycle', 'lifecycle-readonly', 'mobile-390', 'mobile-320', 'mobile-readonly'), default='creation')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    lifecycle = args.case != 'creation'
    script = ROOT / 'web/tests' / ('board-parity-lifecycle.mjs' if lifecycle else 'board-parity-lanes.mjs')
    seed = prepare_lifecycle if lifecycle else prepare
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir()
    codes = []
    for version in ('legacy', 'candidate') if args.version == 'both' else (args.version,):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            if args.case.startswith('mobile'):
                fixture = prepare_mobile_distance(origin, 320 if args.case == 'mobile-320' else 390)
            else:
                fixture = seed(origin)
            env = browser_env(lab, 'chromium')
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, BOARD_FIXTURE=json.dumps(fixture),
                       BOARD_OBSERVE=str(int(args.observe)), BOARD_LANE_CASE=args.case,
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=160)
        codes.append(result.returncode)
        print('Result', version, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
