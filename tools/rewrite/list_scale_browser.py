"""Switch between the board and list, then locate one existing ATLAS task."""

import argparse
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import requests

from browser_env import browser_env
from browser_loopback import browser_test
from list_scale_http import scale_copy
from list_scale_sql import stats
from preview import preview_root
from restore import ROOT, dump, verify_lab


def metadata(origin, atlas, password):
    with requests.Session() as client:
        client.trust_env = False
        base = origin + '/api/v2'
        login = client.post(base + '/login', timeout=10, allow_redirects=False,
                            json={'username': 'mapper', 'password': password})
        login.raise_for_status()
        client.headers['Authorization'] = 'Bearer ' + login.json()['token']
        project = client.get(base + f"/projects/{atlas['project']}", timeout=10, allow_redirects=False)
        task = client.get(base + f"/tasks/{atlas['task']}", timeout=10, allow_redirects=False)
        project.raise_for_status()
        task.raise_for_status()
        data = project.json()
        assert data['identifier'] == 'ATLAS' and task.json()['index'] == 9007
        return dict(project={'id': data['id'], 'title': data['title']}, task=task.json(),
                    list=next(v for v in data['views'] if v['view_kind'] == 'list'),
                    board=next(v for v in data['views'] if v['view_kind'] == 'kanban'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('--version', choices=('legacy', 'candidate', 'both'), default='both')
    parser.add_argument('--width', type=int, choices=(390, 1366))
    parser.add_argument('--raw-restore', action='store_true', help='leave planner statistics absent for this test')
    args = parser.parse_args()
    if args.raw_restore and args.version != 'candidate':
        parser.error('--raw-restore requires --version candidate')
    verify_lab()
    os.umask(0o077)
    web = preview_root(args.bundle)
    versions = ('candidate', 'legacy') if args.version == 'both' else (args.version,)
    env = browser_env(Path(os.environ['ASTERING_LAB_DIR']), 'chromium')
    statuses = []
    with TemporaryDirectory() as work:
        directory = Path(work)
        archive = directory / 'reference.dump'
        digest = dump('reference', archive)
        for version in versions:
            with scale_copy(version, web, directory, archive, digest,
                            analyze=not args.raw_restore) as (origin, db, projects):
                password = os.environ['LAB_LOGIN']
                payload = dict(base=origin, version=version, password=password,
                               widths=[args.width] if args.width else [390, 1366],
                               **metadata(origin, projects['ATLAS'], password))
                print(json.dumps({'version': version, 'rawRestore': args.raw_restore, 'stats': stats(db)}), flush=True)
                statuses.append(browser_test(origin, 'tests/list-scale.mjs', cwd=ROOT / 'web', env=env,
                                             isolated=True, payload=json.dumps(payload)))
    return int(any(statuses))


if __name__ == '__main__':
    raise SystemExit(main())
