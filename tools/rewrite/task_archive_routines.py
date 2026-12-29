"""Verify native Rust routine history through two personal ZIP restores."""

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from identity_contract import user
from restore import database, dump, new, old, restore, verify_lab
from task_archive_relations import download, site, upload
from task_archive_schedule import SETTINGS, archive_tasks, at, configure, imported_tasks, progress
from traffic_http import sql
from versions_contract import change


PROJECT = 'Native archive routine history'
PRIORITY_PROJECT = 'Archive legacy custom priority'
PRIORITY = 'Archive priority one hundred'
QUOTA = 'Archive two configurations in one period'
DAILY = 'Archive paused completed check-in'
PAST = 'Archive completed prior quota period'
EMPTY = 'Archive routine with no recorded periods'
BULK = 'Archive routine spanning multiple history pages'
HISTORY = 'aster_routine_history'
CHECK_FIELDS = ('timezone', 'completed_at')
PROGRESS_FIELDS = ('schedule_key', 'period', 'timezone', 'period_start_at', 'period_end_at',
                   'amount', 'target', 'unit', 'created', 'updated', 'completed_at')
TIMESTAMPS = {'period_start_at', 'period_end_at', 'created', 'updated', 'completed_at'}


def historical(reader, task, days):
    months = {(day[:4], int(day[5:7])) for day in days}
    returns = [reader(f'/tasks/{task}/routine/history?year={year}&month={month}')
               for year, month in sorted(months)]
    return {'checkins': [row for result in returns for row in result['items']],
            'progress': [row for result in returns for row in result['periods']]}


def compare_entries(records, *, packed):
    result = {}
    for kind, fields in (('checkins', CHECK_FIELDS), ('progress', PROGRESS_FIELDS)):
        rows = []
        for row in records[kind]:
            if packed:
                assert set(row) == {'local_date', *fields}, (kind, sorted(row))
            day = row['local_date' if packed else 'date']
            values = [day]
            for key in fields:
                raw = row[key]
                if key in TIMESTAMPS:
                    if packed and raw is not None:
                        assert raw.endswith('Z'), (kind, key)
                    values.append(at(raw))
                else:
                    values.append(raw)
            rows.append(tuple(values))
        result[kind] = sorted(rows, key=lambda row: row[:2])
    return result


def bulk_fixture(source, db, task):
    path = f'/tasks/{task}/routine'
    daily = source(path, {'enabled': True, 'timezone': 'UTC', 'revision': 0}, method='PUT')['routine']
    source(path + '/check-in', {'date': daily['date'], 'revision': daily['revision'], 'completed': True})
    # Keep the older daily schedule distinct from the last 129 weekly periods.
    sql(db, f'''UPDATE task_routine_checkins SET local_date=local_date-1900,
        completed_at=completed_at-interval '1900 days' WHERE task_id={task};
        INSERT INTO task_routine_checkins(task_id,local_date,timezone,completed_at,completed_by_id)
        SELECT task_id,local_date-i,timezone,completed_at-i*interval '1 day',completed_by_id
        FROM task_routine_checkins CROSS JOIN generate_series(1,256) i WHERE task_id={task}''')
    current = daily
    keys = []
    for quota, amount in ((4, 2), (5, 3)):
        current = source(path, {'enabled': True, 'timezone': 'UTC', 'period': 'weekly',
                               'target': quota, 'revision': current['revision']}, method='PUT')['routine']
        progress(source, path.removesuffix('/routine'), current, amount)
        keys.append(current['schedule_key'])
        sql(db, f'''INSERT INTO task_routine_progress(task_id,schedule_key,local_date,period,timezone,
            period_start_at,period_end_at,amount,target,unit,completed_at,completed_by_id,updated_by_id,created,updated)
            SELECT task_id,schedule_key,local_date-i*7,period,timezone,
                period_start_at-i*interval '7 days',period_end_at-i*interval '7 days',amount,target,unit,
                completed_at-i*interval '7 days',completed_by_id,updated_by_id,
                created-i*interval '7 days',updated-i*interval '7 days'
            FROM task_routine_progress CROSS JOIN generate_series(1,128) i
            WHERE task_id={task} AND target={quota}''')
    assert keys[0] != keys[1]


def bulk_history(db, task):
    checks = sql(db, f'''SELECT coalesce(json_agg(c), '[]'::json) FROM (
        SELECT task_id,local_date AS date,timezone,completed_by_id,completed_at AT TIME ZONE 'UTC' AS completed_at
        FROM task_routine_checkins WHERE task_id={task}) c''')
    progress_rows = sql(db, f'''SELECT coalesce(json_agg(p), '[]'::json) FROM (
        SELECT task_id,local_date AS date,schedule_key,period,timezone,amount,target,unit,completed_by_id,updated_by_id,
            completed_at AT TIME ZONE 'UTC' AS completed_at,created AT TIME ZONE 'UTC' AS created,
            updated AT TIME ZONE 'UTC' AS updated,period_start_at AT TIME ZONE 'UTC' AS period_start_at,
            period_end_at AT TIME ZONE 'UTC' AS period_end_at FROM task_routine_progress WHERE task_id={task}) p''')
    return {'checkins': json.loads(checks), 'progress': json.loads(progress_rows)}


def fixture(source, db):
    pid = source.add('/projects', title=PROJECT)
    tasks = {title: source.add(f'/projects/{pid}/tasks', title=title) for title in (QUOTA, DAILY, PAST, BULK, EMPTY)}
    dates = {}

    path = f'/tasks/{tasks[QUOTA]}'
    first = configure(source, path, target=4)
    progress(source, path, first, 2)
    second = configure(source, path, target=5)
    progress(source, path, second, 3)
    assert first['date'] == second['date'] and first['schedule_key'] != second['schedule_key']
    dates[QUOTA] = (second['date'],)

    path = f'/tasks/{tasks[DAILY]}'
    daily = source(path + '/routine', {'enabled': True, 'timezone': 'UTC', 'revision': 0}, method='PUT')['routine']
    checkin = {'date': daily['date'], 'revision': daily['revision'], 'completed': True}
    source(path + '/routine/check-in', checkin)
    yesterday = sql(db, f'''UPDATE task_routine_checkins SET local_date=local_date-1,
        completed_at=completed_at-interval '1 day' WHERE task_id={tasks[DAILY]} RETURNING local_date''')
    assert yesterday < daily['date'] and not source(path + '/routine')['completed_period']
    receipt = source(path + '/routine/check-in', checkin)
    assert receipt['routine']['completed_period'] and receipt['routine']['completed_by_id'] == source.owner.uid
    paused = source(path + '/routine', [change('paused', True)], method='PATCH')['routine']
    assert paused['paused'] and paused['current_amount'] == 1 and not receipt['done']
    dates[DAILY] = (yesterday, daily['date'])

    path = f'/tasks/{tasks[PAST]}'
    older = source(path + '/routine', {'enabled': True, 'timezone': 'UTC', 'period': 'weekly',
                                      'target': 3, 'revision': 0}, method='PUT')['routine']
    progress(source, path, older, 3)
    # Move the synthetic completion to the previous UTC period, keeping its
    # real schedule key and the relative times written by the ordinary API.
    prior = sql(db, f'''UPDATE task_routine_progress SET local_date=local_date-7,
        period_start_at=period_start_at-interval '7 days', period_end_at=period_end_at-interval '7 days',
        created=created-interval '7 days', updated=updated-interval '7 days', completed_at=completed_at-interval '7 days'
        WHERE task_id={tasks[PAST]} RETURNING local_date''')
    assert prior != older['date']
    dates[PAST] = (prior, older['date'])

    path = f'/tasks/{tasks[EMPTY]}'
    empty = configure(source, path, target=5)
    dates[EMPTY] = (empty['date'],)
    bulk_fixture(source, db, tasks[BULK])
    state = {title: source(f'/tasks/{task}/routine') for title, task in tasks.items()}
    history = {title: historical(source, tasks[title], days) for title, days in dates.items()}
    history[BULK] = bulk_history(db, tasks[BULK])
    assert {(p['amount'], p['target']) for p in history[QUOTA]['progress']} == {(2, 4), (3, 5)}
    assert {row['date'] for row in history[DAILY]['checkins']} == set(dates[DAILY])
    assert all(row['completed_at'] for row in history[DAILY]['checkins']) and not history[DAILY]['progress']
    [past] = history[PAST]['progress']
    assert past['completed_at'] and past['completed_by_id'] == source.owner.uid
    assert past['date'] == prior and state[PAST]['current_amount'] == 0
    assert history[EMPTY] == {'checkins': [], 'progress': []}
    assert len(history[BULK]['checkins']) == 257 and len(history[BULK]['progress']) == 258
    assert state[BULK]['current_amount'] == 3
    return tasks, dates, state, history


def inspect_zip(blob, expected):
    cards = archive_tasks(blob, PROJECT)
    assert cards.keys() == expected.keys()
    for title, card in cards.items():
        assert HISTORY in card, f'{title}: archive history object is missing'
        packed = card[HISTORY]
        assert set(packed) == {'checkins', 'progress'}
        assert compare_entries(packed, packed=True) == compare_entries(expected[title], packed=False), title


def check_restored(reader, db, dates, source_state, source_history, prior_ids):
    cards = imported_tasks(reader, PROJECT)
    assert cards.keys() == source_state.keys()
    actual_ids = {row['id'] for row in cards.values()}
    assert len(actual_ids) == len(cards) and actual_ids.isdisjoint(prior_ids), 'restored task IDs'
    for title, row in cards.items():
        routine = row['routine']
        for field in SETTINGS + ('current_amount', 'completed_period', 'schedule_key', 'date'):
            assert routine[field] == source_state[title][field], (title, field)
        assert routine['task_id'] == row['id'] and not row['done']
        assert routine['completed_by_id'] == 0, 'routine projection points at an old account'
        assert at(routine['completed_at']) == at(source_state[title]['completed_at']), title
        history = bulk_history(db, row['id']) if title == BULK else historical(reader, row['id'], dates[title])
        assert compare_entries(history, packed=False) == compare_entries(source_history[title], packed=False), title
        for record in history['checkins'] + history['progress']:
            assert record['task_id'] == row['id'] and record['completed_by_id'] == 0, title
        for record in history['progress']:
            assert record['updated_by_id'] == 0, title
    return actual_ids


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        pg = root / 'reference.dump'
        restore(db, pg, dump('reference', pg))
        with old(db, files) as base:
            origin, destination, final, legacy = [user(base) for _ in range(4)]
            old_owner = site(base, *legacy)
            pid = old_owner.add('/projects', title=PRIORITY_PROJECT)
            old_task = old_owner.add(f'/projects/{pid}/tasks', title=PRIORITY, priority=100)
            assert old_owner(f'/tasks/{old_task}')['priority'] == 100

        failures = []

        def verify(name, operation):
            try:
                operation()
            except (AssertionError, KeyError) as err:
                failures.append(name)
                print(f'FAIL {name}: {err}', flush=True)
            else:
                print(f'PASS {name}', flush=True)

        with new(db, files) as base:
            source, target, second_target, priority_owner = (site(base, *account)
                                                            for account in (origin, destination, final, legacy))
            source_ids, dates, state, history = fixture(source, db)
            print('PASS native source has distinct quota schedules, a paused daily check-in, a completed prior period and 257/258 bulk rows', flush=True)
            blob = download(source, origin[1]['password'])
            verify('native ZIP contains exact routine history without account IDs', lambda: inspect_zip(blob, history))

            def double_restore():
                upload(target, blob)
                first_ids = check_restored(target, db, dates, state, history, source_ids.values())
                exported = download(target, destination[1]['password'])
                inspect_zip(exported, history)
                upload(second_target, exported)
                check_restored(second_target, db, dates, state, history, set(source_ids.values()) | first_ids)

            def custom_priority():
                original = download(priority_owner, legacy[1]['password'])
                assert archive_tasks(original, PRIORITY_PROJECT)[PRIORITY]['priority'] == 100
                upload(second_target, original)
                restored = imported_tasks(second_target, PRIORITY_PROJECT)[PRIORITY]
                assert restored['priority'] == 100 and restored['id'] != old_task

            verify('two independent Rust restores preserve history, configuration and current period', double_restore)
            verify('.81 priority 100 survives a Rust ZIP restore', custom_priority)
        assert not failures, ', '.join(failures)


if __name__ == '__main__':
    main()
