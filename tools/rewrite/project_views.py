"""Exercise the two project-view applications in separate disposable databases."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import signal
import subprocess

import requests

from browser_apps import app_copy, terminate
from browser_env import browser_env
from favorite_projection import check as check_favorite_board
from restore import ROOT, verify_lab
from traffic_http import sql


def projection_fixture(origin, db, version):
    api = origin + '/api/v2'
    with requests.Session() as client:
        login = client.post(api + '/login', json={'username': 'reader', 'password': os.environ['LAB_LOGIN']}, timeout=10)
        assert login.status_code == 200
        client.headers['Authorization'] = 'Bearer ' + login.json()['token']

        def post(path, body):
            response = client.post(api + path, json=body, timeout=10)
            assert response.status_code == 201, (path, response.status_code)
            return response.json()

        source = post('/projects', {'title': 'Projection source'})
        target = post('/projects', {'title': 'Projection destination'})
        favorite = post(f"/projects/{source['id']}/tasks", {'title': 'Before projection edit', 'is_favorite': True})
        task_path = api + f"/tasks/{favorite['id']}"
        stored = client.get(task_path, timeout=10)
        assert stored.status_code == 200, ('favorite setup', stored.status_code)
        if not stored.json().get('is_favorite'):
            update = client.patch(task_path, json=[{'op': 'add', 'path': '/is_favorite', 'value': True}],
                                  headers={'Content-Type': 'application/json-patch+json'}, timeout=10)
            assert update.status_code == 200, ('favorite setup', update.status_code)
            assert update.json()['is_favorite']
        rule = post('/filters', {'title': 'Projection open tasks', 'filters': {
            'filter': f"project = {source['id']} && done = false",
        }})
    virtual = -int(rule['id']) - 1
    task = int(favorite['id'])
    # The original .81 case augments Favorites with a manual board that is
    # absent in the UI. Seed the same shape only in this isolated clone.
    fake_board = int(sql(db, f"""WITH view AS (
        INSERT INTO project_views(project_id,view_kind,title,position,bucket_configuration_mode,created,updated)
        VALUES (-1,3,'Favorite fixture',400,1,now(),now()) RETURNING id
    ), bucket AS (
        INSERT INTO buckets(title,project_view_id,position,created_by_id,created,updated)
        SELECT 'Favorite fixture',view.id,100,users.id,now(),now()
        FROM view CROSS JOIN users WHERE users.username='reader' RETURNING id,project_view_id
    ), link AS (
        INSERT INTO task_buckets(task_id,bucket_id,project_view_id)
        SELECT {task},id,project_view_id FROM bucket RETURNING project_view_id
    ) SELECT project_view_id FROM link"""))
    if version == 'legacy':
        assert sql(db, f"""WITH placed AS (
            INSERT INTO task_buckets(task_id,bucket_id,project_view_id)
            SELECT {task},b.id,b.project_view_id FROM project_views v
            JOIN buckets b ON b.id = v.default_bucket_id
            WHERE v.project_id={virtual} AND v.view_kind=3
            ON CONFLICT (task_id,project_view_id) DO UPDATE SET bucket_id=EXCLUDED.bucket_id
            RETURNING 1
        ) SELECT count(*) FROM placed""") == '1'
    return json.dumps({'source': source['id'], 'target': target['id'], 'task': task, 'virtual': virtual,
                       'fakeBoard': fake_board})


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('suite', choices=('gantt', 'table', 'table-links', 'list', 'listperf', 'privacy', 'catalogue', 'background', 'layouts', 'filterrail', 'hierarchy', 'projection', 'virtualcatalogue', 'mobile-pages'))
    options.add_argument('output', type=Path)
    options.add_argument('web', type=Path)
    options.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    options.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    options.add_argument('--observe', action='store_true')
    args = options.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/project-views-flows.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir(mode=0o700, exist_ok=False)
    versions = ('legacy', 'candidate') if args.version == 'both' else (args.version,)
    codes = []
    for version in versions:
        folder = output / version
        folder.mkdir()
        with app_copy(version, web) as (origin, db):
            if args.suite == 'catalogue':
                assert sql(db, """WITH created AS (
                    INSERT INTO users(username,password,email,issuer,language,created,updated)
                    SELECT fixture.username,seed.password,fixture.username || '@example.test','local','en',now(),now()
                    FROM (VALUES ('catalogue-owner'),('catalogue-viewer')) AS fixture(username)
                    CROSS JOIN users AS seed WHERE seed.username='reader' RETURNING 1
                ) SELECT count(*) FROM created""") == '2'
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(folder), APP_VERSION=version,
                       APP_VIEWS_CASE=args.suite, APP_VIEWS_OBSERVE='1' if args.observe else '0',
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            if args.suite == 'projection':
                env['APP_PROJECTION_FIXTURE'] = projection_fixture(origin, db, version)
                if version == 'candidate':
                    check_favorite_board(origin, db, json.loads(env['APP_PROJECTION_FIXTURE']))
            print('Starting', version, args.engine, args.suite, flush=True)
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=220)
            codes.append(result.returncode)
            print('Result', version, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
