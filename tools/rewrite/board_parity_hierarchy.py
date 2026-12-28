"""Check groups, source permissions, relationships, recurrence, and voice in disposable applications."""

import argparse
from datetime import datetime, timedelta, timezone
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


def fixture(origin, db):
    req, owner, other = clients(origin + '/api', ('reader', 'editor'))
    with owner, other:
        source = req('/projects', {'title': 'Hierarchy permissions'}, status=201)['id']
        auxiliary = req('/projects', {'title': 'Shared read-only hierarchy'}, who=other, status=201)['id']
        req(f'/projects/{auxiliary}/users', {'username': 'reader', 'permission': 0}, who=other, status=201)

        def task(project, title, who=owner, done=False):
            return req(f'/projects/{project}/tasks', {'title': title, 'done': done}, who=who, status=201)['id']

        parent = task(source, 'Matching parent')
        active = task(source, 'Matching active child')
        finished = task(source, 'Matching finished child', done=True)
        shared = task(auxiliary, 'Matching read-only child', who=other)
        for child in (active, finished):
            req(f'/tasks/{parent}/relations', {'other_task_id': child, 'relation_kind': 'subtask'}, status=201)
        view = req(f'/projects/{source}/views', {'title': 'Overlap', 'view_kind': 'kanban',
                                               'bucket_configuration_mode': 'filter', 'bucket_configuration': [
                                                   {'title': 'Open', 'filter': {'filter': 'done = false'}},
                                                   {'title': 'All', 'filter': {'filter': 'done = true || done = false'}},
                                               ]}, status=201)['id']
        record = req('/filters', {'title': 'Hierarchy sources', 'filters': {
            'filter': f'done = false && (project = {source} || project = {auxiliary})',
        }}, status=201)
        virtual = -int(record['id']) - 1
        saved = next(row for row in req(f'/projects/{virtual}')['views'] if row['view_kind'] == 'kanban')
        # The old test imports placements for the personal board. Let both
        # applications read the same explicit memberships through their API.
        assert sql(db, f'''WITH placement AS (
            INSERT INTO task_buckets (task_id,bucket_id,project_view_id)
            SELECT t.id, b.id, b.project_view_id FROM tasks t JOIN buckets b ON b.project_view_id={int(saved['id'])}
            WHERE t.id IN ({int(active)},{int(shared)}) AND b.id={int(saved['default_bucket_id'])}
            ON CONFLICT (task_id,project_view_id) DO UPDATE SET bucket_id=EXCLUDED.bucket_id
            RETURNING 1
        ) SELECT count(*) FROM placement''') == '2'
    return dict(source=source, view=view, parent=parent, active=active, finished=finished,
                auxiliary=auxiliary, shared=shared, virtual=virtual, saved=saved['id'])


def relations(origin, db):
    req, owner, other = clients(origin + '/api', ('reader', 'editor'))
    with owner, other:
        source = req('/projects', {'title': 'Project relation route'}, status=201)['id']
        private = req('/projects', {'title': 'Private relation route'}, who=other, status=201)['id']

        def make(project, title, who=owner):
            return req(f'/projects/{project}/tasks', {'title': title}, who=who, status=201)['id']

        primary = make(source, 'Launch plan')
        alternate = make(source, 'Second parent plan')
        child = make(source, 'Design work')
        leaf = make(source, 'Review draft')
        plain = make(source, 'Ordinary relation')
        hidden = make(private, 'Private parent sentinel', other)
        for parent, member, kind in ((primary, child, 'subtask'), (alternate, child, 'subtask'),
                                     (child, leaf, 'subtask'), (primary, plain, 'related')):
            req(f'/tasks/{parent}/relations', {'other_task_id': member, 'relation_kind': kind}, status=201)
        # A stored relation can survive a grant being removed. Preserve those
        # two rows in the synthetic clone without granting access to the parent.
        assert sql(db, f'''WITH relation AS (
            INSERT INTO task_relations (task_id,other_task_id,relation_kind,created_by_id,created)
            SELECT source.task, source.other, source.kind, u.id, now()
            FROM (VALUES ({int(child)},{int(hidden)},'parenttask'),({int(hidden)},{int(child)},'subtask'))
                AS source(task,other,kind)
            CROSS JOIN users u WHERE u.username='editor' RETURNING 1
        ) SELECT count(*) FROM relation''') == '2'
        views = req(f'/projects/{source}')['views']
        list_view = next(row for row in views if row['view_kind'] == 'list')
        board_view = next(row for row in views if row['view_kind'] == 'kanban')
    return dict(source=source, view=list_view['id'], primary=primary, alternate=alternate,
                board=board_view['id'], active=child, leaf=leaf, plain=plain, hidden=hidden)


def recurrence(origin, _db):
    req, owner, reader = clients(origin + '/api', ('reader', 'editor'))
    with owner, reader:
        project = req('/projects', {'title': 'Recurring board work'}, status=201)['id']
        req(f'/projects/{project}/users', {'username': 'editor', 'permission': 0}, status=201)
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        original = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=1)
        weekly = req(f'/projects/{project}/tasks', {
            'title': 'Weekly field check', 'bucket_id': view['default_bucket_id'],
            'repeat_after': 604800, 'repeat_mode': 2,
            'start_date': (original - timedelta(hours=2)).isoformat(),
            'due_date': original.isoformat(),
            'end_date': (original + timedelta(hours=1)).isoformat(),
        }, status=201)['id']
    return dict(project=project, view=view['id'], default=view['default_bucket_id'],
                done=view['done_bucket_id'], weekly=weekly)


def speech(origin, _db):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        project = req('/projects', {'title': 'Station navigation'}, status=201)['id']
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        buckets = f'/projects/{project}/views/{view["id"]}/buckets'
        position = max(row['position'] for row in req(buckets)['items'])
        named = {}
        for offset, title in enumerate(('Review', 'Waiting', 'Final'), 1):
            named[title.lower()] = req(buckets, {'title': title, 'position': position + offset * 100}, status=201)['id']
        for lane, prefix in ((view['default_bucket_id'], 'First station'), (named['review'], 'Review station')):
            req(f'/projects/{project}/tasks/bulk', {'tasks': [
                {'title': f'{prefix} {i:02}', 'bucket_id': lane} for i in range(1, 31)
            ]}, status=201)
    return dict(project=project, view=view['id'], default=view['default_bucket_id'], **named)


def indicators(origin, _db):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        project = req('/projects', {'title': 'Task card indicators'}, status=201)['id']
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        view_id = view['id']
        first = view['default_bucket_id']
        lanes = f'/projects/{project}/views/{view_id}/buckets'
        first_position = next(row['position'] for row in req(lanes)['items'] if row['id'] == first)
        limited = req(lanes, {'title': 'Limited review', 'position': first_position + 10, 'limit': 10}, status=201)['id']
        tasks = req(f'/projects/{project}/tasks/bulk', {'tasks': [
            {'title': 'Has a description', 'description': '<p>Review the measurement notes.</p>', 'bucket_id': first},
            {'title': 'Empty paragraph', 'description': '<p></p>', 'bucket_id': first},
            {'title': 'No description', 'description': '', 'bucket_id': first},
            {'title': 'Capacity sample A', 'bucket_id': limited},
            {'title': 'Capacity sample B', 'bucket_id': limited},
        ]}, status=201)['tasks']
        ids = {row['title']: row['id'] for row in tasks}
    return dict(project=project, view=view_id, first=first, limited=limited,
                full=ids['Has a description'], placeholder=ids['Empty paragraph'], empty=ids['No description'])


def card_clicks(origin, _db):
    req, owner, reader = clients(origin + '/api', ('reader', 'editor'))
    with owner, reader:
        project = req('/projects', {'title': 'Task card activation'}, status=201)['id']
        req(f'/projects/{project}/users', {'username': 'editor', 'permission': 0}, status=201)
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        lanes = req(f'/projects/{project}/views/{view["id"]}/buckets')['items']
        parent_lane = next(row['id'] for row in lanes if row['title'] == 'Doing')
        tasks = req(f'/projects/{project}/tasks/bulk', {'tasks': [
            {'title': 'Inspect the card surface', 'bucket_id': view['default_bucket_id']},
            {'title': 'Complete from the identifier', 'bucket_id': view['default_bucket_id']},
            {'title': 'Source procedure', 'bucket_id': parent_lane},
        ]}, status=201)['tasks']
        first, second, parent = (row['id'] for row in tasks)
        req(f'/tasks/{parent}/relations', {'other_task_id': first, 'relation_kind': 'subtask'}, status=201)
    return dict(project=project, view=view['id'], first=first, second=second, parent=parent)


def toolbar(origin, _db):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        project = req('/projects', {'title': 'Task toolbar dimensions'}, status=201)['id']
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        item = req(f'/projects/{project}/tasks', {
            'title': 'Align the survey markers', 'bucket_id': view['default_bucket_id'],
        }, status=201)['id']
        if not req(f'/tasks/{item}').get('subscription'):
            req(f'/subscriptions/task/{item}', method='POST', status=201)
    return dict(project=project, view=view['id'], item=item)


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('output', type=Path)
    options.add_argument('web', type=Path)
    options.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    setups = {'columns': fixture, 'relations': relations, 'parent-hints': relations, 'recurrence': recurrence, 'speech': speech,
              'indicators': indicators, 'card-clicks': card_clicks, 'toolbar': toolbar}
    options.add_argument('--case', choices=tuple(setups), default='columns')
    args = options.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/board-parity-hierarchy.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir(exist_ok=False)
    codes = []
    for version in ('legacy', 'candidate') if args.version == 'both' else (args.version,):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, 'chromium')
            setup = setups[args.case]
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, BOARD_HIERARCHY_CASE=args.case, BOARD_FIXTURE=json.dumps(setup(origin, db)),
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=160)
            codes.append(result.returncode)
            print('Result', version, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
