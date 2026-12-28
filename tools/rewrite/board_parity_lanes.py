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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('web', type=Path)
    parser.add_argument('--version', choices=('legacy', 'candidate', 'both'), default='both')
    parser.add_argument('--observe', action='store_true')
    parser.add_argument('--case', choices=('creation', 'lifecycle', 'lifecycle-readonly'), default='creation')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    lifecycle = args.case.startswith('lifecycle')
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
            env = browser_env(lab, 'chromium')
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, BOARD_FIXTURE=json.dumps(seed(origin)),
                       BOARD_OBSERVE=str(int(args.observe)), BOARD_LANE_CASE=args.case,
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=160)
        codes.append(result.returncode)
        print('Result', version, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
