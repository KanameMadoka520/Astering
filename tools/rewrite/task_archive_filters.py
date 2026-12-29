"""Exercise native .81 view filters and identifier contention in the isolated lab."""

from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZipFile

from identity_contract import user
from record_contention import compete
from restore import database, dump, new, old, restore, verify_lab
from task_archive_relations import download, site, upload
from traffic_http import sql
from versions_contract import change


CREATOR = 'Archive creator filter'
WINDOW = 'Archive reminder filter'
REFERENCES = 'Archive reference filters'
WINDOW_RULE = 'reminders >= 2033-06-05 && reminders < 2033-06-10'


def project(reader, name):
    [row] = [row for row in reader('/projects')['items'] if row['title'] == name]
    return row['id']


def archived_projects(data):
    with ZipFile(BytesIO(data)) as archive:
        return json.loads(archive.read('data.json'))


def view(reader, pid, title, rule):
    reader.add(f'/projects/{pid}/views', title=title, view_kind='list', filter={'filter': rule})


def visible(reader, pid, title):
    root = f'/projects/{pid}'
    [definition] = [row for row in reader(root)['views'] if row['title'] == title]
    return {row['title'] for row in reader(f'{root}/views/{definition["id"]}/tasks')['items']}


def expect_visible(reader, pid, title, expected):
    assert visible(reader, pid, title) == expected, title


def native(source, account, pid, rules):
    for name, (rule, expected) in rules.items():
        view(source, pid, name, rule)
        expect_visible(source, pid, name, expected)
    contents = download(source, account[1]['password'])
    [saved] = [row for row in archived_projects(contents) if row['id'] == pid]
    exact = {name: saved_rule for name, (saved_rule, _) in rules.items()}
    archive_rules = {row['title']: row['filter']['filter'] for row in saved['views'] if row['title'] in rules}
    assert archive_rules == exact
    return contents, saved


def creator_fixture(base, account):
    source = site(base, *account)
    origin = account[1]['username']
    pid = source.add('/projects', title=CREATOR)
    task = source.add(f'/projects/{pid}/tasks', title='Original author card')
    row = source(f'/tasks/{task}')
    assert row['created_by']['username'] == origin
    assert not row.get('assignees'), 'Fixture position assumes no default assignee'
    rules = {'By original author': (f'created_by = {origin}', {'Original author card'})}
    data, _ = native(source, account, pid, rules)
    print('.81 creator: username filter matches the original author with no assigned user', flush=True)
    return data


def reminder_fixture(base, account):
    source = site(base, *account)
    pid = source.add('/projects', title=WINDOW)
    dates = {'In window': ('2033-06-07',), 'Outside both ends': ('2033-06-02', '2033-06-13'),
             'No reminder': ()}
    expected = {}
    for title, days in dates.items():
        reminders = [f'{day}T12:00:00Z' for day in days]
        source.add(f'/projects/{pid}/tasks', title=title, reminders=[{'reminder': when} for when in reminders])
        expected[title] = set(reminders)
    data, saved = native(source, account, pid, {'Reminder window': (WINDOW_RULE, {'In window'})})
    assert {task['title']: {row['reminder'] for row in (task['reminders'] or [])}
            for task in saved['tasks']} == expected
    print('.81 reminders: only the card with one reminder inside the window matches', flush=True)
    return data


def reference_fixture(base, account):
    source = site(base, *account)
    pid = source.add('/projects', title=REFERENCES)
    first, second = [source.add(f'/projects/{pid}/tasks', title=title) for title in ('First source card', 'Second source card')]
    unused = source.add('/labels', title='Unused label in original archive')
    rules = {'Unused label': (f'labels = {unused}', set()), 'After first source task': (f'id > {first}', {'Second source card'})}
    data, saved = native(source, account, pid, rules)
    assert all(not row.get('labels') for row in saved['tasks'])
    print('.81 references: the archive omits the unused label and the ID range selects only the second card', flush=True)
    return data, (first, second), unused


def identifier_fixture(base, accounts):
    stem = uuid4().hex[:6].upper()
    codes = ('X' + stem, 'Y' + stem)
    archives = []
    names = []
    for index, (account, order) in enumerate(zip(accounts, (codes, codes[::-1]), strict=True)):
        source = site(base, *account)
        titles = [f'Identifier race {index} {rank}' for rank in range(2)]
        originals = [source.add('/projects', title=title, identifier=code, position=(rank + 1) * 100)
                     for rank, (title, code) in enumerate(zip(titles, order, strict=True))]
        data = download(source, account[1]['password'])
        assert [(row['title'], row['identifier']) for row in archived_projects(data) if row['id'] in originals] == list(zip(titles, order))
        for pid in originals:
            source(f'/projects/{pid}', [change('identifier', '')], method='PATCH')
            assert source(f'/projects/{pid}')['identifier'] == ''
        archives.append(data)
        names.append(titles)
    print('.81 identifiers: native archives traverse the same two available codes in opposite orders', flush=True)
    return archives, codes, names


def creator_roundtrip(target, target_account, data):
    upload(target, data)
    pid = project(target, CREATOR)
    [card] = target(f'/projects/{pid}/tasks')['items']
    assert card['created_by']['username'] == target_account[1]['username']
    assert not card.get('assignees')
    assert not visible(target, pid, 'By original author'), 'Source username must not be changed into the importer when evaluating the filter'
    # Also exercise a matching creator on an imported view without sharing/importing accounts.
    view(target, pid, 'By importing author', f'created_by = {target_account[1]["username"]}')
    assert visible(target, pid, 'By importing author') == {'Original author card'}


def reminder_roundtrip(target, data):
    upload(target, data)
    pid = project(target, WINDOW)
    assert visible(target, pid, 'Reminder window') == {'In window'}, 'A single reminder must satisfy both bounds'


def reference_roundtrip(target, data, old_ids, unused):
    upload(target, data)
    pid = project(target, REFERENCES)
    cards = {card['title']: card['id'] for card in target(f'/projects/{pid}/tasks')['items']}
    assert set(cards.values()).isdisjoint(old_ids) and min(cards.values()) > max(old_ids)
    target(f'/tasks/{cards["First source card"]}/labels', {'label_id': unused}, code=201)
    return pid


def identifiers_roundtrip(db, targets, archives, codes, names):
    # In this disposable database hold the first insert briefly at the point
    # where the importer has taken its identifier lock. Both requests can run
    # at once, and old per-project lock order can be observed without load.
    sql(db, """CREATE FUNCTION archive_identifier_delay() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.title IN ('Identifier race 0 0','Identifier race 1 0') THEN
                PERFORM pg_sleep(0.8);
            END IF;
            RETURN NEW;
        END $$;
        CREATE TRIGGER archive_identifier_delay BEFORE INSERT ON projects
            FOR EACH ROW EXECUTE PROCEDURE archive_identifier_delay();""")
    deadlocks = 'SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()'
    initial = int(sql(db, deadlocks))

    def attempt(target, data):
        try:
            upload(target, data)
        except AssertionError as err:
            return str(err)
        return 'ok'

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = compete(pool, lambda: attempt(targets[0], archives[0]), lambda: attempt(targets[1], archives[1]))
    delta = int(sql(db, deadlocks)) - initial
    print(f'Rust identifiers: imports={results} deadlocks={delta}', flush=True)
    assert results == ('ok', 'ok') and delta == 0
    retained = []
    for target, titles in zip(targets, names, strict=True):
        rows = [target(f'/projects/{project(target, title)}') for title in titles]
        retained.extend(row['identifier'] for row in rows if row['identifier'])
    assert sorted(retained) == sorted(codes), 'Each original abbreviation must be claimed once'


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        source = root / 'baseline.pgdump'
        restore(db, source, dump('reference', source))
        # A fresh service keeps each stage within .81's default anonymous request budget.
        with old(db, files) as base:
            target_accounts = [user(base) for _ in range(5)]
        with old(db, files) as base:
            creator, reminder, refs, *identifier_owners = [user(base) for _ in range(5)]
            creator_data = creator_fixture(base, creator)
            reminder_data = reminder_fixture(base, reminder)
            reference_data, old_ids, unused = reference_fixture(base, refs)
            archives, codes, names = identifier_fixture(base, identifier_owners)

        # Model a target which has assigned the same number to an unrelated
        # label. Only this test's known, unused row in the disposable DB moves.
        target_id = target_accounts[2][0]
        assert sql(db, f'''UPDATE labels SET created_by_id={target_id}
            WHERE id={unused} AND created_by_id={refs[0]} RETURNING id''') == str(unused)
        failures = []

        def verify(name, operation):
            try:
                result = operation()
            except (AssertionError, KeyError) as err:
                print(f'FAIL Rust {name}: {err}', flush=True)
                failures.append(name)
                return None
            print(f'PASS Rust {name}', flush=True)
            return result

        with new(db, files) as base:
            targets = [site(base, *account) for account in target_accounts]
            verify('creator ownership and matching usernames', lambda: creator_roundtrip(targets[0], target_accounts[0], creator_data))
            verify('reminder bounds match one row', lambda: reminder_roundtrip(targets[1], reminder_data))
            pid = verify('reference fixture imported with new task IDs', lambda: reference_roundtrip(targets[2], reference_data, old_ids, unused))
            if pid is not None:
                verify('missing label never matches the same-numbered target label',
                       lambda: expect_visible(targets[2], pid, 'Unused label', set()))
                verify('old task ID range only matches the remapped second task',
                       lambda: expect_visible(targets[2], pid, 'After first source task', {'Second source card'}))
            verify('reverse-order identifier imports', lambda: identifiers_roundtrip(db, targets[3:], archives, codes, names))
        assert not failures, ', '.join(failures)


if __name__ == '__main__':
    main()
