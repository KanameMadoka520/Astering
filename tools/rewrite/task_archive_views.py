"""Round-trip project layouts through real .81 and Rust personal ZIPs in the lab."""

from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZipFile

from identity_contract import user
from restore import database, dump, new, old, restore, verify_lab
from task_archive_relations import download, site, upload
from versions_contract import change

PROJECT = 'Portable board layout'
BOARD_TITLES = ('Review board', 'Delivery board')
TASK_TITLES = ('First card', 'Second card', 'Third card')
# Cards are in display order within each lane. The default lane is deliberately
# the second lane and the done lane is empty in both boards.
PLACEMENT = (
    ((TASK_TITLES[2],), TASK_TITLES[:2], ()),
    ((), (TASK_TITLES[1], TASK_TITLES[0], TASK_TITLES[2]), ()),
)


def lane_titles(board):
    return tuple(f'{board} {name}' for name in ('Queue', 'Focus', 'Closed'))


def fixture(source, identifier):
    project = source.add('/projects', title=PROJECT, identifier=identifier)
    root = f'/projects/{project}'
    gap = source.add(root + '/tasks', title='Leave a gap')
    tasks = {title: source.add(root + '/tasks', title=title) for title in TASK_TITLES}
    source(f'/tasks/{gap}', method='DELETE', code=204)
    for board, placement in zip(BOARD_TITLES, PLACEMENT):
        fields = {'title': board, 'view_kind': 'kanban', 'bucket_configuration_mode': 'manual'}
        view = source.add(root + '/views', **fields)
        route = f'{root}/views/{view}'
        buckets = route + '/buckets'
        lanes = [source.add(buckets, title=name, limit=7 + i) for i, name in enumerate(lane_titles(board))]
        source(route, {**fields, 'default_bucket_id': lanes[1], 'done_bucket_id': lanes[2]}, method='PUT')
        for lane, titles in zip(lanes, placement):
            for title in titles:
                source(f'{buckets}/{lane}/tasks', {'task_id': tasks[title]}, method='PUT')
        order = (title for titles in placement for title in titles)
        for position, title in enumerate(order, 1):
            source(f'/tasks/{tasks[title]}/position', {'project_view_id': view, 'position': position * 1024}, method='PUT')
        policy = {'repeat_return_mode': 'bucket', 'repeat_return_bucket_id': lanes[0]}
        source(f'/tasks/{tasks[TASK_TITLES[0]]}/repeat-buckets/{view}', policy, method='PUT')
    source.add(root + '/views', title='One task', view_kind='list',
               filter={'filter': f'id = {tasks[TASK_TITLES[1]]}'})
    source.add(root + '/views', title='Computed board', view_kind='kanban', bucket_configuration_mode='filter',
               bucket_configuration=[{'title': 'First only', 'filter': {'filter': f'id = {tasks[TASK_TITLES[0]]}'}}])
    return project


def read_layout(reader, project, label):
    root = f'/projects/{project}'
    row = reader(root)
    custom = [view for view in row['views'] if view['title'] in BOARD_TITLES]
    print(f'{label}: custom_boards={len(custom)} has_identifier={bool(row["identifier"])}', flush=True)
    assert sorted(view['title'] for view in custom) == sorted(BOARD_TITLES), f'{label}: custom boards'
    ids = {'projects': {project}, 'views': set(), 'buckets': set(), 'tasks': set()}
    tasks = {}
    for board, expected in zip(BOARD_TITLES, PLACEMENT):
        view = next(view for view in custom if view['title'] == board)
        assert view['view_kind'] == 'kanban' and view['bucket_configuration_mode'] == 'manual'
        ids['views'].add(view['id'])
        lanes = reader(f'{root}/views/{view["id"]}/buckets/tasks')['items']
        by_title = {lane['title']: lane for lane in lanes}
        names = lane_titles(board)
        assert set(names) <= by_title.keys(), f'{label}: {board} lane titles'
        assert [by_title[name]['limit'] for name in names] == [7, 8, 9], f'{label}: {board} lane limits'
        assert view['default_bucket_id'] == by_title[names[1]]['id'], f'{label}: {board} default lane'
        assert view['done_bucket_id'] == by_title[names[2]]['id'], f'{label}: {board} done lane'
        all_cards = [task for lane in lanes for task in lane.get('tasks') or []]
        assert sorted(task['title'] for task in all_cards) == sorted(TASK_TITLES), f'{label}: {board} cards'
        for name, titles in zip(names, expected):
            cards = sorted(by_title[name].get('tasks') or [], key=lambda t: t['position'])
            assert tuple(task['title'] for task in cards) == titles, f'{label}: {board} lane and card order'
        tasks = {task['title']: task['id'] for task in all_cards}
        assert {task['title']: task['index'] for task in all_cards} == dict(zip(TASK_TITLES, range(2, 5)))
        policy = reader(f'/tasks/{tasks[TASK_TITLES[0]]}/repeat-buckets/{view["id"]}')
        assert policy['repeat_return_mode'] == 'bucket', f'{label}: {board} repeat mode'
        assert policy['repeat_return_bucket_id'] == by_title[names[0]]['id'], f'{label}: {board} repeat lane'
        ids['tasks'].update(task['id'] for task in all_cards)
        ids['buckets'].update(by_title[name]['id'] for name in names)
    assert len(ids['tasks']) == len(TASK_TITLES)
    filtered = next(view for view in row['views'] if view['title'] == 'One task')
    assert filtered['filter']['filter'] == f'id = {tasks[TASK_TITLES[1]]}'
    computed = next(view for view in row['views'] if view['title'] == 'Computed board')
    assert computed['bucket_configuration_mode'] == 'filter'
    [column] = computed['bucket_configuration']
    assert column['filter']['filter'] == f'id = {tasks[TASK_TITLES[0]]}'
    ids['views'].update((filtered['id'], computed['id']))
    return row['identifier'], ids


def archive_project(archive, project, identifier):
    with ZipFile(BytesIO(archive)) as compressed:
        [row] = [row for row in json.loads(compressed.read('data.json')) if row['id'] == project]
    assert row['identifier'] == identifier
    boards = {view['title']: view for view in row['views'] if view['title'] in BOARD_TITLES}
    assert set(boards) == set(BOARD_TITLES)
    tasks = {task['id']: task['title'] for task in row['tasks']}
    for board, placements in zip(BOARD_TITLES, PLACEMENT):
        view = boards[board]['id']
        buckets = {bucket['title']: bucket['id'] for bucket in row['buckets'] if bucket['project_view_id'] == view}
        positions = {record['task_id']: record['position'] for record in row['positions'] if record['project_view_id'] == view}
        for name, titles in zip(lane_titles(board), placements):
            cards = [record['task_id'] for record in row['task_buckets']
                     if record['project_view_id'] == view and record['bucket_id'] == buckets[name]]
            assert tuple(tasks[task] for task in sorted(cards, key=positions.__getitem__)) == titles


def import_project(target, archive, label):
    upload(target, archive)
    [project] = [row['id'] for row in target('/projects')['items'] if row['title'] == PROJECT]
    identifier, ids = read_layout(target, project, label)
    return project, identifier, ids


def assert_remapped(before, after):
    for kind in before:
        assert before[kind].isdisjoint(after[kind]), f'Old {kind} IDs were reused'


def main():
    os.umask(0o077)
    verify_lab()
    identifier = 'LAY' + uuid4().hex[:6].upper()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        pg = root / 'reference.dump'
        restore(db, pg, dump('reference', pg))
        with old(db, files) as base:
            source_account, target_account, final_account = [user(base) for _ in range(3)]
            source = site(base, *source_account)
            original = fixture(source, identifier)
            _, old_ids = read_layout(source, original, '.81 source')
            archive = download(source, source_account[1]['password'])
            archive_project(archive, original, identifier)
            # The identifier is global. Release it after export so that the
            # first restore tests the free case without touching the archive.
            source(f'/projects/{original}', [change('identifier', '')], method='PATCH')
            assert not source(f'/projects/{original}')['identifier']

        with new(db, files) as base:
            target = site(base, *target_account)
            restored, kept, imported_ids = import_project(target, archive, '.81 to Rust')
            assert kept == identifier, 'An available project identifier must be retained'
            assert_remapped(old_ids, imported_ids)
            print('PASS .81 ZIP restores both boards and retains an available identifier', flush=True)

            second = download(target, target_account[1]['password'])
            archive_project(second, restored, identifier)
            final = site(base, *final_account)
            _, collided, final_ids = import_project(final, second, 'Rust to fresh account')
            assert not collided, 'The newly imported project must omit a conflicting identifier'
            assert target(f'/projects/{restored}')['identifier'] == identifier, 'The existing project changed'
            assert_remapped(old_ids, final_ids)
            assert_remapped(imported_ids, final_ids)
            follow = final.add(f'/projects/{next(iter(final_ids["projects"]))}/tasks', title='After import')
            assert final(f'/tasks/{follow}')['index'] == 5
            print('PASS Rust ZIP restores both boards and leaves the existing identifier intact', flush=True)


if __name__ == '__main__':
    main()
