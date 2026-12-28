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
        table_view = next(row for row in views if row['view_kind'] == 'table')
    return dict(source=source, view=list_view['id'], primary=primary, alternate=alternate,
                board=board_view['id'], table=table_view['id'], active=child, leaf=leaf, plain=plain, hidden=hidden)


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


def unlink(origin, _db):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        project = req('/projects', {'title': 'Read back a detached subtask'}, status=201)
        views = {view['view_kind']: view for view in req(f"/projects/{project['id']}")['views']}
        lane = views['kanban']['default_bucket_id']
        path = f"/projects/{project['id']}/tasks/bulk"
        tasks = req(path, {'tasks': [
            {'title': title, 'bucket_id': lane}
            for title in ('Parent work', 'Child work', 'Unchanged parent', 'Unchanged child')
        ]}, status=201)['tasks']
        parent, child, other, member = (row['id'] for row in tasks)
        for root, leaf in ((parent, child), (other, member)):
            req(f'/tasks/{root}/relations', {'other_task_id': leaf, 'relation_kind': 'subtask'}, status=201)
    return dict(project=project['id'], board=views['kanban']['id'], table=views['table']['id'],
                parent=parent, child=child, other=other, member=member)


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


def long_groups(origin, db):
    req, owner = clients(origin + '/api', ('reader',))
    with owner:
        project = req('/projects', {'title': 'Four production columns'}, status=201)['id']
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        columns = f'/projects/{project}/views/{view["id"]}/buckets'
        lanes = req(columns)['items']
        production, review, published = (row['id'] for row in lanes)
        assert production == view['default_bucket_id'] and published == view['done_bucket_id']
        for lane, title in zip(lanes, ('Production', 'Review', 'Published'), strict=True):
            req(f'{columns}/{lane["id"]}', {'title': title, 'position': lane['position'], 'limit': 0}, method='PUT')
        later = req(columns, {'title': 'Later', 'position': lanes[-1]['position'] + 100}, status=201)['id']
        rows = [(n, f'Step {n:02}', production, n <= 2) for n in range(1, 28)]
        rows[2] = (3, '【第三阶段·角色剧情】视频制作：第十二集 结局分支 A（夜之章）', production, False)
        rows[3] = (4, '【第三阶段·角色剧情】视频制作：第十二集 结局分支 B（晨之章）', production, False)
        rows += [(40, '【第三阶段·角色剧情】全部视频与配乐整理', production, False),
                 (30, 'Review child of production', review, False), (31, 'Story review', review, False),
                 (32, 'Visual review', review, False), (41, 'Phase B', review, False), (50, 'Total goal', review, False),
                 (60, 'Side quest', published, True), (35, 'Published sample', published, True),
                 (70, 'Loop X', published, True), (71, 'Loop Y', published, True)]
        stored = req(f'/projects/{project}/tasks/bulk', {'tasks': [
            {'title': title, 'bucket_id': lane, 'done': done} for _, title, lane, done in rows
        ]}, status=201)['tasks']
        by_title = {row['title']: row['id'] for row in stored}
        ids = {n: by_title[title] for n, title, _, _ in rows}
        # Older creation moves already-completed tasks into Done. The baseline
        # imported two completed cards in Production to test honest progress.
        assert sql(db, f'''WITH restored AS (
            UPDATE task_buckets SET bucket_id={int(production)}
              WHERE project_view_id={int(view['id'])} AND task_id IN ({int(ids[1])},{int(ids[2])}) RETURNING 1
        ) SELECT count(*) FROM restored''') == '2'
        edges = [(40, n) for n in range(1, 28)] + [(40, 30), (50, 40), (50, 41), (41, 31), (41, 32), (41, 35), (60, 31)]
        for parent, child in edges:
            req(f'/tasks/{ids[parent]}/relations', {'other_task_id': ids[child], 'relation_kind': 'subtask'}, status=201)
        x, y = int(ids[70]), int(ids[71])
        assert sql(db, f'''WITH added AS (
            INSERT INTO task_relations (task_id,other_task_id,relation_kind,created_by_id,created)
            SELECT source.task, source.other, source.kind, u.id, now()
              FROM (VALUES ({x},{y},'subtask'),({x},{y},'parenttask'),
                           ({y},{x},'subtask'),({y},{x},'parenttask')) source(task,other,kind)
              CROSS JOIN users u WHERE u.username='reader' RETURNING 1
        ) SELECT count(*) FROM added''') == '4'
        positions = ','.join(f'({int(ids[n])},{order})' for order, (n, _, _, _) in enumerate(rows, 1))
        assert sql(db, f'''WITH placed AS (
            INSERT INTO task_positions (task_id,project_view_id,position)
              SELECT source.task, {int(view['id'])}, source.position FROM (VALUES {positions}) source(task,position)
              ON CONFLICT (task_id,project_view_id) DO UPDATE SET position=EXCLUDED.position RETURNING 1
        ) SELECT count(*) FROM placed''') == str(len(rows))
    return dict(project=project, view=view['id'], production=production, review=review, published=published, later=later,
                phase=ids[40], chinese_one=ids[3], chinese_two=ids[4], review_parent=ids[41],
                visual_review=ids[32], movable=ids[30], loop_x=ids[70], loop_y=ids[71])


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('output', type=Path)
    options.add_argument('web', type=Path)
    options.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    setups = {'columns': fixture, 'relations': relations, 'unlink': unlink, 'parent-hints': relations, 'recurrence': recurrence, 'speech': speech,
              'indicators': indicators, 'card-clicks': card_clicks, 'toolbar': toolbar, 'long-groups': long_groups}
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
