"""Check saved kanban completion, private placement and rollback on a disposable .81 clone."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients
from tasks_contention import observe, wait
from traffic_http import sql


def kanban(req, project, who):
    view = next(v for v in req(project, who=who)['views'] if v['view_kind'] == 'kanban')
    route = f"{project}/views/{view['id']}"
    buckets = req(route + '/buckets', who=who)['items']
    return route, view['default_bucket_id'], buckets[1]['id'], view['done_bucket_id']


def saved(req, project, who):
    record = req('/filters', {'title': 'Completion on saved views', 'filters': {
        'filter': f'project = {project}',
    }}, who=who, status=201)
    return kanban(req, f"/projects/{-record['id'] - 1}", who)


def card_lanes(req, board, who):
    lanes = req(board[0] + '/buckets/tasks', who=who)['items']
    cards = {card['id']: lane['id'] for lane in lanes for card in lane.get('tasks') or []}
    return lanes, cards


def assert_lane(req, board, who, task, expected, *, legacy=False):
    # .81 updates private placements from a post-commit listener.
    deadline = monotonic() + (8 if legacy else 0)
    while True:
        lanes, cards = card_lanes(req, board, who)
        if cards.get(task) == expected:
            if not legacy:
                for lane in lanes:
                    assert lane['count'] == len(lane.get('tasks') or []), lane['id']
            return
        assert monotonic() < deadline, (board[0], task, expected, cards)
        sleep(0.1)


def patch_done(req, task, value, who):
    return req(f'/tasks/{task}', [{'op': 'replace', 'path': '/done', 'value': value}],
               'PATCH', who=who)


def move(req, board, who, task, target, source=None, status=200):
    data = {'task_id': task}
    if source is not None:
        data['from_bucket_id'] = source
    return req(f'{board[0]}/buckets/{target}/tasks', data, 'PUT', who=who, status=status)


def placement(db, board, task):
    view = int(board[0].rsplit('/', 1)[1])
    return sql(db, f'SELECT bucket_id FROM task_buckets WHERE project_view_id={view} AND task_id={int(task)}')


def layout_setup(req, owner, reader, editor, stranger):
    project = req('/projects', {'title': 'Private saved kanban completion fixture'}, status=201)['id']
    path = f'/projects/{project}'
    req(path + '/users', {'username': 'reader', 'permission': 0}, status=201)
    req(path + '/users', {'username': 'editor', 'permission': 1}, status=201)
    task = req(path + '/tasks', {'title': 'Completion with a manual lane'}, status=201)['id']
    native = kanban(req, path, owner)
    private = saved(req, project, owner)
    shared = saved(req, project, reader)
    no_done = saved(req, project, editor)
    hidden = saved(req, project, stranger)
    return path, task, native, private, shared, no_done, hidden


def observe_legacy(base):
    req, owner, reader, editor, stranger = clients(base)
    with owner, reader, editor, stranger:
        _, task, _, private, shared, _, _ = layout_setup(req, owner, reader, editor, stranger)
        assert_lane(req, private, owner, task, private[1], legacy=True)
        patch_done(req, task, True, editor)
        assert_lane(req, private, owner, task, private[3], legacy=True)
        assert_lane(req, shared, reader, task, shared[3], legacy=True)
        patch_done(req, task, False, editor)
        assert_lane(req, private, owner, task, private[1], legacy=True)
        assert_lane(req, shared, reader, task, shared[1], legacy=True)
        print('PASS .81 private board listener and reopening behavior', flush=True)


def candidate(base, db):
    req, owner, reader, editor, stranger = clients(base)
    with owner, reader, editor, stranger:
        path, task, native, private, shared, no_done, hidden = layout_setup(req, owner, reader, editor, stranger)
        view = req(no_done[0], who=editor)
        fields = {k: view[k] for k in ('title', 'view_kind', 'bucket_configuration_mode', 'position')}
        req(no_done[0], {**fields, 'default_bucket_id': 0, 'done_bucket_id': 0}, 'PUT', who=editor)
        req(private[0] + '/buckets/tasks', who=reader, status=403)
        assert not card_lanes(req, hidden, stranger)[1] and not placement(db, hidden, task)
        move(req, private, owner, task, private[2], private[1])
        move(req, no_done, editor, task, no_done[2], no_done[1])
        req(f'/tasks/{task}', [{'op': 'replace', 'path': '/title', 'value': 'Edited in another lane'}],
            'PATCH', who=editor)
        assert_lane(req, private, owner, task, private[2])

        patch_done(req, task, True, editor)
        for board, who in [(native, editor), (private, owner), (shared, reader)]:
            assert_lane(req, board, who, task, board[3])
        assert_lane(req, no_done, editor, task, no_done[2])
        move(req, private, owner, task, private[1], source=private[2], status=409)
        assert req(f'/tasks/{task}')['done']

        blocker = req(path + '/tasks', {'title': 'Existing card in a full lane'}, status=201)['id']
        move(req, private, owner, blocker, private[2], private[1])
        limit = f'{private[0]}/buckets/{private[2]}'
        saved_bucket = req(private[0] + '/buckets')['items'][1]
        req(limit, {'title': saved_bucket['title'], 'position': saved_bucket['position'], 'limit': 1}, 'PUT')
        move(req, private, owner, task, private[2], source=private[3], status=412)
        assert req(f'/tasks/{task}')['done']
        assert_lane(req, shared, reader, task, shared[3])
        assert_lane(req, native, editor, task, native[3])
        req(limit, {'title': saved_bucket['title'], 'position': saved_bucket['position'], 'limit': 0}, 'PUT')
        move(req, private, owner, task, private[2], source=private[3])
        assert not req(f'/tasks/{task}')['done']
        assert_lane(req, private, owner, task, private[2])
        assert_lane(req, shared, reader, task, shared[1])

        # A filter the editor can see may contain legacy syntax the new parser
        # rejects. Editing the actual project must still update valid boards.
        invalid = saved(req, int(path.rsplit('/', 1)[1]), editor)
        fid = -int(invalid[0].split('/')[2]) - 1
        sql(db, f"UPDATE saved_filters SET filters='{{\"filter\":\"unknown = x\"}}' WHERE id={fid}")
        second = req(path + '/tasks/bulk', {'tasks': [{'title': 'Created done', 'done': True}]},
                     status=201)['tasks'][0]['id']
        assert_lane(req, private, owner, second, private[3])
        assert_lane(req, no_done, editor, second, no_done[1])
        assert_lane(req, shared, reader, second, shared[3])

        # A filter may gain a completed task from an older writer or a new
        # grant with no existing placement. Reads and move guards agree.
        view_id = int(private[0].rsplit('/', 1)[1])
        sql(db, f'DELETE FROM task_buckets WHERE task_id={int(second)} AND project_view_id={view_id}')
        assert_lane(req, private, owner, second, private[3])
        assert not placement(db, private, second)
        move(req, private, owner, second, private[2], source=private[3])
        assert not req(f'/tasks/{second}')['done']
        assert_lane(req, private, owner, second, private[2])
        assert_lane(req, shared, reader, second, shared[1])

        # A legacy JSON string can encode a NUL although PostgreSQL text
        # parameters cannot carry it into the filter's search predicate.
        sql(db, f"UPDATE saved_filters SET filters='{{\"s\":\"\\u0000\"}}' WHERE id={fid}")

        req(path + '/users/reader', method='DELETE', status=204)
        req('/tasks/bulk', {'task_ids': [task, second], 'fields': ['done'], 'values': {'done': True}},
            'PUT', who=editor)
        assert_lane(req, private, owner, task, private[3])
        assert_lane(req, native, editor, task, native[3])
        assert placement(db, shared, task) == str(shared[1])
        assert not card_lanes(req, shared, reader)[1]
        assert not placement(db, hidden, task) and not placement(db, hidden, second)
        assert placement(db, private, task) == str(private[3])
        print('PASS candidate manual moves, completion/reopen, capacity rollback, grants and batch', flush=True)
        return private, task, second


def transfer_race(base, db):
    req, owner, editor = clients(base, ('mapper', 'editor'))
    with owner, editor:
        projects = [req('/projects', {'title': title}, status=201)['id']
                    for title in ('Transfer source', 'Transfer destination')]
        source, target = projects
        for project in projects:
            req(f'/projects/{project}/users', {'username': 'editor', 'permission': 1}, status=201)
        task, other = (req(f'/projects/{source}/tasks', {'title': title}, status=201)['id']
                       for title in ('Private placement to reset', 'Private placement to keep'))
        fields = {'title': 'Transfer and private placement', 'filters': {
            'filter': f'project = {source} || project = {target}',
        }}
        fid = int(req('/filters', fields, who=editor, status=201)['id'])
        board = kanban(req, f'/projects/{-fid - 1}', editor)
        moved = req(board[0] + '/buckets', who=editor)['items'][1]['id']
        for card in (task, other):
            move(req, board, editor, card, moved, board[1])
            assert placement(db, board, card) == str(moved)

        # Pause a normal filter save after it has acquired its filter row.
        # Then wait for a real task transfer to be blocked on that same row
        # before letting the save compute and persist the placement.
        sql(db, f"""CREATE FUNCTION hold_filter_transfer() RETURNS trigger LANGUAGE plpgsql
            AS $$ BEGIN PERFORM pg_advisory_xact_lock(72033,{fid}); RETURN NEW; END $$;
            CREATE TRIGGER hold_filter_transfer AFTER UPDATE ON saved_filters
            FOR EACH ROW WHEN (OLD.id={fid}) EXECUTE PROCEDURE hold_filter_transfer()""")
        with ThreadPoolExecutor(max_workers=2) as pool, observe(db) as query:
            before = query('SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()')
            pid = int(query(f'SELECT pg_backend_pid() FROM pg_advisory_lock(72033,{fid})'))
            holder = f"SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND {pid}=ANY(pg_blocking_pids(pid))"
            save = pool.submit(req, f'/filters/{fid}', {**fields, 'title': 'Concurrent private save'},
                               'PUT', who=editor, status=(200, 409))
            try:
                wait(lambda: query(f'SELECT count(*) FROM ({holder}) held') == '1', 4,
                     'filter save did not reach its barrier')
                transfer = pool.submit(req, f'/tasks/{task}', [
                    {'op': 'replace', 'path': '/project_id', 'value': target},
                ], 'PATCH', who=owner, status=(200, 409))
                blocked = f"""SELECT EXISTS(SELECT FROM pg_stat_activity waiter JOIN ({holder}) held
                    ON held.pid=ANY(pg_blocking_pids(waiter.pid)) WHERE waiter.datname=current_database())"""
                wait(lambda: query(blocked) == 't', 4, 'transfer did not wait for the filter save')
            finally:
                assert query(f'SELECT pg_advisory_unlock(72033,{fid})') == 't'
            saved = save.result(timeout=10)
            transferred = transfer.result(timeout=10)
            after = query('SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()')
            assert after == before, f'PostgreSQL deadlocks changed from {before} to {after}'
            assert saved['title'] == 'Concurrent private save', saved
            assert transferred['project_id'] == target, transferred
        assert_lane(req, board, editor, task, board[1])
        assert_lane(req, board, editor, other, moved)
        assert placement(db, board, task) == str(board[1])
        assert placement(db, board, other) == str(moved)
        print('PASS concurrent saved filter update and project transfer, placement reset with no deadlock', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--observe-legacy', action='store_true')
    modes.add_argument('--transfer-race', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        folder = Path(work)
        files = folder / 'files'
        files.mkdir()
        snapshot = folder / 'snapshot'
        restore(db, snapshot, dump('reference', snapshot))
        if args.observe_legacy:
            with old(db, files) as base:
                observe_legacy(base)
            return
        if args.transfer_race:
            with new(db, files) as base:
                transfer_race(base, db)
            return
        with new(db, files) as base:
            private, task, second = candidate(base, db)
        with old(db, files) as base:
            req, owner = clients(base, ('mapper',))
            with owner:
                assert_lane(req, private, owner, task, private[3], legacy=True)
                assert_lane(req, private, owner, second, private[3], legacy=True)
            print('PASS .81 reads the persisted candidate placements after rollback', flush=True)


if __name__ == '__main__':
    main()
