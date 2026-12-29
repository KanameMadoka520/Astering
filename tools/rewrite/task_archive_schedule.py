"""Round-trip calendar tasks and ordinary/routine reminders in native .81 ZIPs."""

from datetime import datetime
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from identity_contract import user
from restore import database, dump, new, old, restore, verify_lab
from task_archive_relations import download, site, upload
from versions_contract import change


SCHEDULE = 'Archive schedule project'
ALARM_PROJECT = 'Archive routine alarm project'
ALL_DAY = 'Archive civil monthly task'
TIMED = 'Archive timed weekly task'
DONE = 'Archive completed task'
ROUTINE = 'Archive weekly progress'
ALARM = 'Archive routine with period alarm'
FIELDS = ('all_day', 'all_day_start', 'all_day_end', 'repeat_after', 'repeat_mode', 'done', 'percent_done')
INSTANTS = ('start_date', 'end_date', 'due_date', 'done_at')
SETTINGS = ('enabled', 'paused', 'timezone', 'period', 'reset_hour', 'reset_minute', 'week_start', 'month_day', 'target', 'unit')
ZONE = 'America/New_York'


def at(value):
    return datetime.fromisoformat(value) if value else None


def reminders(row):
    return {((r.get('relative_to') or ''), r.get('relative_period', 0), at(r.get('reminder')))
            for r in row.get('reminders') or []}


def archive_tasks(blob, project):
    with ZipFile(BytesIO(blob)) as archive:
        [record] = [row for row in json.loads(archive.read('data.json')) if row['title'] == project]
        return {row['title']: row for row in record['tasks']}


def configure(source, task, *, target):
    settings = {'enabled': True, 'paused': False, 'timezone': ZONE, 'period': 'weekly',
                'reset_hour': 4, 'reset_minute': 25, 'week_start': 1, 'month_day': 1,
                'target': target, 'unit': 'sessions'}
    current = source(task + '/routine')
    row = source(task + '/routine', {**settings, 'revision': current['revision']}, method='PUT')['routine']
    assert {field: row[field] for field in SETTINGS} == settings
    return row


def progress(source, task, row, amount):
    receipt = source(task + '/routine/progress', {'date': row['date'], 'revision': row['revision'], 'amount': amount})
    assert receipt['routine']['current_amount'] == amount


def schedule_fixture(source, account):
    project = source.add('/projects', title=SCHEDULE)
    root = f'/projects/{project}/tasks'
    civil = source.add(root, title=ALL_DAY, all_day=True, all_day_start='2033-01-31',
                       all_day_end='2033-02-02', repeat_mode=1, percent_done=0.25)
    timed = source.add(root, title=TIMED, repeat_after=604800, percent_done=0.4,
                       start_date='2033-03-13T00:00:00-05:00', end_date='2033-03-13T06:00:00-04:00',
                       due_date='2033-03-13T09:00:00-04:00', reminders=[
                           {'relative_to': 'due_date', 'relative_period': -1800},
                           {'reminder': '2033-03-13T01:30:00-05:00'},
                           {'reminder': '2033-03-13T03:30:00-04:00'},
                       ])
    done = source.add(root, title=DONE, percent_done=1)
    source(f'/tasks/{done}', [change('done', True)], method='PATCH')
    routine_id = source.add(root, title=ROUTINE)
    path = f'/tasks/{routine_id}'
    earlier = configure(source, path, target=4)
    progress(source, path, earlier, 2)
    current = configure(source, path, target=5)
    progress(source, path, current, 3)
    year, month, _ = current['date'].split('-')
    history = source(f'{path}/routine/history?year={year}&month={int(month)}')
    assert {(item['schedule_key'], item['amount']) for item in history['periods']} == {
        (earlier['schedule_key'], 2), (current['schedule_key'], 3)
    }
    ids = {ALL_DAY: civil, TIMED: timed, DONE: done, ROUTINE: routine_id}
    source_tasks = {title: source(f'/tasks/{task}') for title, task in ids.items()}
    blob = download(source, account[1]['password'])
    exported = archive_tasks(blob, SCHEDULE)
    assert set(exported) == set(ids)
    for title, row in exported.items():
        for field in FIELDS + INSTANTS + ('reminders',):
            assert row[field] == source_tasks[title][field], (title, field)
    assert exported[ALL_DAY]['all_day_end'] == '2033-02-02' and exported[ALL_DAY]['repeat_mode'] == 1
    assert exported[TIMED]['all_day'] is False and exported[TIMED]['repeat_after'] == 604800
    assert at(exported[TIMED]['start_date']) == at('2033-03-13T05:00:00Z')
    assert len(reminders(exported[TIMED])) == 3
    assert exported[DONE]['done'] is True and at(exported[DONE]['done_at']).year > 1
    routine = exported[ROUTINE]['routine']
    assert routine['timezone'] == ZONE and routine['current_amount'] == 3
    assert routine['schedule_key'] == current['schedule_key']
    with ZipFile(BytesIO(blob)) as archive:
        assert not any('routine' in name for name in archive.namelist())
        assert earlier['schedule_key'].encode() not in archive.read('data.json')
    print('PASS .81 ZIP includes civil and timed schedules, completion, three reminders and current routine progress. Prior configuration history is absent.', flush=True)
    source(f'/tasks/{civil}', [change('done', True)], method='PATCH')
    next_civil = source(f'/tasks/{civil}')
    assert next_civil['all_day_start'] == '2033-02-28' and not next_civil['done']
    return blob, exported, next_civil


def alarm_fixture(source, account):
    project = source.add('/projects', title=ALARM_PROJECT)
    task = source.add(f'/projects/{project}/tasks', title=ALARM)
    route = f'/tasks/{task}'
    configure(source, route, target=3)
    source(route, [change('reminders', [{'relative_to': 'routine_period_end', 'relative_period': -3600}])], method='PATCH')
    blob = download(source, account[1]['password'])
    row = archive_tasks(blob, ALARM_PROJECT)[ALARM]
    [(relation, offset, _)] = list(reminders(row))
    assert (relation, offset) == ('routine_period_end', -3600) and row['routine']['timezone'] == ZONE
    print('PASS .81 ZIP preserves the routine period-end reminder offset and timezone', flush=True)
    return blob, row


def imported_tasks(target, title):
    [project] = [row for row in target('/projects')['items'] if row['title'] == title]
    return {row['title']: target(f'/tasks/{row["id"]}')
            for row in target(f'/projects/{project["id"]}/tasks')['items']}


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
            origin, alarm_origin, destination, alarm_destination = [user(base) for _ in range(4)]
            ordinary, exported, next_civil = schedule_fixture(site(base, *origin), origin)
            alarm, saved_alarm = alarm_fixture(site(base, *alarm_origin), alarm_origin)

        failures = []

        def verify(name, operation):
            try:
                operation()
            except (AssertionError, KeyError) as err:
                failures.append(name)
                print(f'FAIL Rust {name}: {err}', flush=True)
            else:
                print(f'PASS Rust {name}', flush=True)

        def check_fields(actual, expected, *, newly_completed=False):
            for field in FIELDS:
                assert actual[field] == expected[field], (field, actual[field], expected[field])
            for field in INSTANTS:
                if field == 'done_at' and newly_completed:
                    # The completion actions were issued at different times.
                    assert at(actual[field]).year > 1 and at(expected[field]).year > 1, field
                else:
                    assert at(actual[field]) == at(expected[field]), (field, actual[field], expected[field])
            assert reminders(actual) == reminders(expected), 'reminder instants and offsets'

        def check_routine(actual, expected):
            assert 'routine' in actual, 'archived routine is missing from restored task'
            for field in SETTINGS + ('current_amount', 'completed_period'):
                assert actual['routine'][field] == expected['routine'][field], field

        with new(db, files) as base:
            target = site(base, *destination)

            def regular():
                upload(target, ordinary)
                cards = imported_tasks(target, SCHEDULE)
                for title in (ALL_DAY, TIMED, DONE):
                    verify(title, lambda: check_fields(cards[title], exported[title]))
                verify('routine configuration and current progress', lambda: check_routine(cards[ROUTINE], exported[ROUTINE]))
                path = f'/tasks/{cards[ALL_DAY]["id"]}'
                target(path, [change('done', True)], method='PATCH')
                verify('first monthly civil recurrence after restore',
                       lambda: check_fields(target(path), next_civil, newly_completed=True))

            def period_alarm():
                recipient = site(base, *alarm_destination)
                upload(recipient, alarm)
                card = imported_tasks(recipient, ALARM_PROJECT)[ALARM]
                check_routine(card, saved_alarm)
                assert reminders(card) == reminders(saved_alarm)

            verify('ordinary ZIP import', regular)
            verify('routine period-end ZIP import', period_alarm)
        assert not failures, ', '.join(failures)


if __name__ == '__main__':
    main()
