"""Compare project list boundaries, task column controls, and filtered deletion."""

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
from traffic_http import sql


def prepare(origin, db):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        colored = req('/projects', {'title': 'Survey list', 'hex_color': '00db60'}, status=201)
        project = int(colored['id'])
        views = req(f'/projects/{project}')['views']
        list_view = next(view['id'] for view in views if view['view_kind'] == 'list')
        board_view = next(view['id'] for view in views if view['view_kind'] == 'kanban')
        req(f'/projects/{project}/views/{board_view}', method='DELETE', status=204)
        assert all(view['view_kind'] != 'kanban' for view in req(f'/projects/{project}')['views'])
        tasks = req(f'/projects/{project}/tasks/bulk', {'tasks': [
            {'title': f'Survey record {i:02}'} for i in range(1, 56)
        ]}, status=201)['tasks']

        board = int(req('/projects', {'title': 'Staffed board'}, status=201)['id'])
        view = next(view for view in req(f'/projects/{board}')['views'] if view['view_kind'] == 'kanban')
        current = int(view['default_bucket_id'])
        assert sql(db, f'''UPDATE buckets SET title='Arrange the next survey and its support crew' WHERE id={current}
            RETURNING 1''') == '1'
        member_task = int(req(f'/projects/{board}/tasks', {
            'title': 'Align the whole team', 'bucket_id': current,
        }, status=201)['id'])
        columns = req(f'/projects/{board}/views/{view["id"]}/buckets')['items']
        origin_column = next(column['title'] for column in columns if column['id'] == current)
        destination = next(column for column in columns if column['id'] not in (current, view['done_bucket_id']))
        last_position = max(column['position'] for column in columns)
        for offset in range(1, 7):
            req(f'/projects/{board}/views/{view["id"]}/buckets', {
                'title': f'Follow-up column {offset}', 'position': last_position + offset * 10,
            }, status=201)
        assert sql(db, f'''WITH members AS (
            INSERT INTO users (username,email,issuer,language,created,updated)
            SELECT 'witness' || n, 'witness' || n || '@example.test', 'local', 'en', now(), now()
            FROM generate_series(1,12) AS n RETURNING id
        ), assigned AS (
            INSERT INTO task_assignees(task_id,user_id,created)
            SELECT {member_task}, id, now() FROM members RETURNING 1
        ) SELECT count(*) FROM assigned''') == '12'
    return dict(project=project, list_view=list_view, first=tasks[0]['id'], last=tasks[-1]['id'],
                board=board, view=view['id'], member_task=member_task, current=current, origin_column=origin_column,
                destination=destination['id'], destination_title=destination['title'])


def prepare_deletion(origin):
    req, owner = clients(origin + '/api', ('reader',))
    fixtures = {}
    with owner:
        for width in (1440, 390):
            project = req('/projects', {'title': f'Filtered ferry board {width}'}, status=201)['id']
            view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
            route = f'/projects/{project}/views/{view["id"]}/buckets'
            lanes = req(route)['items']
            while len(lanes) < 5:
                lanes.append(req(route, {'title': f'Quay {len(lanes) + 1}'}, status=201))
            target = next(lane for lane in lanes if lane['id'] not in (view['default_bucket_id'], view['done_bucket_id']))
            items = req(f'/projects/{project}/tasks/bulk', {'tasks': [
                {'title': 'Ferry manifest to delete', 'priority': 5, 'bucket_id': target['id']},
                {'title': 'Ferry route to retain', 'priority': 5, 'bucket_id': target['id']},
                {'title': 'Inspect the jetty to retain', 'priority': 4, 'bucket_id': target['id']},
                {'title': 'Ferry staging to retain at low priority', 'priority': 1, 'bucket_id': target['id']},
            ]}, status=201)['tasks']
            fixtures[str(width)] = {'project': project, 'view': view['id'], 'lane': target['id'], 'tasks': items}
    return fixtures


def prepare_move(origin):
    req, owner = clients(origin + '/api', ('reader',))
    fixtures = {}
    with owner:
        for width in (1440, 390):
            name = f'Archive shipment {width}'
            source = req('/projects', {'title': f'Harbour requests {width}'}, status=201)
            target = req('/projects', {'title': name}, status=201)
            views = [next(view for view in req(f"/projects/{project['id']}")['views']
                          if view['view_kind'] == 'kanban') for project in (source, target)]
            current, destination = views
            source_route = f"/projects/{source['id']}/views/{current['id']}/buckets"
            lanes = req(source_route)['items']
            while len(lanes) < 5:
                lanes.append(req(source_route, {'title': f'Pier {len(lanes) + 1}'}, status=201))
            moving = req(f"/projects/{source['id']}/tasks", {
                'title': f'Shipment to relocate {width}', 'bucket_id': current['default_bucket_id'],
                'is_favorite': True,
            }, status=201)
            siblings = []
            for index, lane in enumerate(lanes):
                siblings.append(req(f"/projects/{source['id']}/tasks", {
                    'title': f'Shipment to retain on pier {index + 1}',
                    'bucket_id': lane['id'], 'done': lane['id'] == current['done_bucket_id'],
                }, status=201))
            fixtures[str(width)] = dict(source=source['id'], current=current['id'],
                                        target=target['id'], destination=destination['id'], name=name,
                                        task=moving, siblings=siblings)
    return fixtures


def prepare_filtered_move(origin):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        project = req('/projects', {'title': 'Filtered ferry moves'}, status=201)['id']
        path = f'/projects/{project}'
        view = next(row for row in req(path)['views'] if row['view_kind'] == 'kanban')
        route = f'{path}/views/{view["id"]}/buckets'
        columns = req(route)['items']
        source = next(lane for lane in columns if lane['id'] == view['default_bucket_id'])
        destination = req(route, {'title': 'Arrivals', 'position': max(col['position'] for col in columns) + 10},
                          status=201)
        tasks = req(path + '/tasks/bulk', {'tasks': [
            {'title': title, 'priority': priority, 'bucket_id': source['id']}
            for title, priority in [('Ferry manifest', 5), ('Ferry schedule', 4),
                                    ('Ferry storage', 1), ('Warehouse inventory', 5)]
        ]}, status=201)['tasks']
        req(path + '/users', {'username': 'visitor', 'permission': 0}, status=201)
        return dict(project=project, view=view['id'], source=source, destination=destination, tasks=tasks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('web', type=Path)
    parser.add_argument('--version', choices=('legacy', 'candidate', 'both'), default='both')
    parser.add_argument('--scenario',
                        choices=('columns', 'list', 'deletion', 'project-move', 'filtered-move', 'all'),
                        default='all')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    output.mkdir()
    browser = ROOT / 'web/tests/board-parity-edges.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(browser.read_bytes()).hexdigest(), flush=True)
    codes = []
    for version in ('legacy', 'candidate') if args.version == 'both' else (args.version,):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            if args.scenario == 'deletion':
                fixture = prepare_deletion(origin)
            elif args.scenario == 'project-move':
                fixture = prepare_move(origin)
            elif args.scenario == 'filtered-move':
                fixture = prepare_filtered_move(origin)
            else:
                fixture = prepare(origin, db)
            env = browser_env(lab, 'chromium')
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, BOARD_EDGES_CASE=args.scenario, BOARD_FIXTURE=json.dumps(fixture),
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + browser.name], cwd=ROOT / 'web', env=env, timeout=160)
        codes.append(result.returncode)
        print('Result', version, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
