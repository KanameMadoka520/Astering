"""Verify a 100-child board and its scopes on a disposable synthetic copy."""

import argparse
import json
import os
from pathlib import Path
import re

from browser_apps import app_copy
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, verify_lab
from roundtrip import clients
from traffic_http import sql


def fixture(origin, db):
    sql(db, "UPDATE users SET language='en' WHERE username='editor'")
    request, owner, reader = clients(origin + '/api', ('reader', 'editor'))
    with owner, reader:
        project = request('/projects', {'title': 'Relay field programme'}, status=201)
        project_id = int(project['id'])
        private = request('/projects', {'title': 'Private relay ledger'}, status=201)
        request(f'/projects/{project_id}/users', {'username': 'editor', 'permission': 0}, status=201)
        view = next(item for item in request(f'/projects/{project_id}')['views'] if item['view_kind'] == 'kanban')
        view_id = int(view['id'])
        path = f'/projects/{project_id}/views/{view_id}/buckets'
        lanes = request(path)['items']
        draft, review, published = (int(lane['id']) for lane in lanes)
        assert draft == view['default_bucket_id'] and published == view['done_bucket_id']
        for lane, title in zip(lanes, ('Draft', 'Review', 'Published'), strict=True):
            request(f'{path}/{lane["id"]}', {'title': title, 'position': lane['position']}, method='PUT')
        verify = int(request(path, {'title': 'Verification', 'position': lanes[-1]['position'] + 100}, status=201)['id'])
        task_path = f'/projects/{project_id}/tasks'
        titles = [f'{"Relay" if number % 10 == 0 else "Survey"} step {number:03}' for number in range(1, 101)]
        planned = [draft] * 30 + [review] * 24 + [verify] * 24 + [published] * 22
        stored = request(task_path + '/bulk', {'tasks': [
            {'title': title, 'bucket_id': lane, 'done': lane == published}
            for title, lane in zip(titles, planned, strict=True)
        ]}, status=201)['tasks']
        ids = {row['title']: int(row['id']) for row in stored}
        children = [ids[title] for title in titles]
        parent = request(task_path, {'title': 'Relay parent survey', 'bucket_id': draft}, status=201)
        nested = request(task_path, {'title': 'Relay nested check', 'bucket_id': published, 'done': True}, status=201)
        private_task = request(f'/projects/{private["id"]}/tasks', {
            'title': 'Private relay extra check', 'done': True,
        }, status=201)
        parent_id, nested_id, private_id = (int(task['id']) for task in (parent, nested, private_task))
        for root, leaf in [(parent_id, child) for child in children + [private_id]] + [(children[9], nested_id)]:
            request(f'/tasks/{root}/relations', {'other_task_id': leaf, 'relation_kind': 'subtask'}, status=201)
        # An imported manual order puts the parent on page two in Draft.
        positions = ','.join(f'({task},{i})' for i, task in enumerate(children + [parent_id, nested_id], 1))
        assert sql(db, f'''WITH ordered AS (
            INSERT INTO task_positions (task_id,project_view_id,position)
            SELECT entry.task, {view_id}, entry.position FROM (VALUES {positions}) entry(task,position)
            ON CONFLICT (task_id,project_view_id) DO UPDATE SET position=EXCLUDED.position RETURNING 1
        ) SELECT count(*) FROM ordered''') == '102'
        for who, count in ((owner, 101), (reader, 100)):
            record = request(f'/tasks/{parent_id}', who=who)
            assert len(record['related_tasks']['subtask']) == count
            assert record['done'] is False
        return dict(project=project, view=view_id, lanes=dict(draft=draft, review=review, verify=verify, published=published),
                    parent=parent, nested=nested, privateTitle=private_task['title'], sample=titles[9])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('evidence')
    parser.add_argument('--before', action='store_true', help='reproduce the old mixed counts')
    parser.add_argument('--width', type=int, choices=(390, 1366))
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    assert re.fullmatch(r'board-requirements-[a-z0-9-]+', args.evidence)
    output = lab / args.evidence
    output.mkdir()
    web = preview_root(args.bundle)
    with app_copy('candidate', web) as (origin, db):
        payload = dict(base=origin, password=os.environ['LAB_LOGIN'], before=args.before,
                       widths=[args.width] if args.width else [390, 1366], output=str(output), **fixture(origin, db))
        return browser_test(origin, 'tests/board-requirements.mjs', cwd=ROOT / 'web', env=browser_env(lab, 'chromium'),
                            isolated=True, payload=json.dumps(payload))


if __name__ == '__main__':
    raise SystemExit(main())
