"""Check ID and view boundaries when restoring a native .81 personal archive."""

from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from identity_contract import user
from restore import database, dump, new, old, restore, verify_lab
from task_archive_relations import download, site, upload
from traffic_http import sql


FIRST = 'Archive boundary first project'
SECOND = 'Archive boundary second project'
HIGH = 'Original number 42'
LOW = 'Original number 7'
UNNUMBERED = 'Original unnumbered card'
EARLY = 'Second project early card'
LATE = 'Second project late card'
COLUMN = 'Archive second computed column'
NUMBER = 'Archive numbered list'
TASK_ORDER = (HIGH, EARLY, UNNUMBERED, LATE, LOW)


def tasks(reader, path):
    return reader(path + '/tasks')['items']


def titles(reader, path):
    return sorted(card['title'] for card in tasks(reader, path))


def view(reader, project, name):
    [item] = [row for row in reader(f'/projects/{project}')['views'] if row['title'] == name]
    return item, f'/projects/{project}/views/{item["id"]}'


def saved_view(reader, fid):
    project = -fid - 1
    root = f'/projects/{project}'
    layout = next(row for row in reader(root)['views'] if row['view_kind'] == 'list')
    return f'{root}/views/{layout["id"]}'


def fixture(source, db):
    # Archive traversal, project IDs, global task IDs and project indexes do
    # not agree. The removed card leaves a real boundary absent from data.json.
    first = source.add('/projects', title=FIRST, position=200)
    second = source.add('/projects', title=SECOND, position=100)
    high = source.add(f'/projects/{first}/tasks', title=HIGH)
    early = source.add(f'/projects/{second}/tasks', title=EARLY)
    deleted = source.add(f'/projects/{first}/tasks', title='Deleted boundary card')
    unnumbered = source.add(f'/projects/{first}/tasks', title=UNNUMBERED)
    late = source.add(f'/projects/{second}/tasks', title=LATE)
    low = source.add(f'/projects/{first}/tasks', title=LOW)
    source(f'/tasks/{deleted}', method='DELETE', code=204)
    indexes = {high: 42, low: 7, unnumbered: 0}
    values = ','.join(f'({ident}::bigint,{index}::bigint)' for ident, index in indexes.items())
    assert set(map(int, sql(db, f'''UPDATE tasks t SET "index"=i.number
        FROM (VALUES {values}) AS i(id,number)
        WHERE t.id=i.id AND t.project_id={first} RETURNING t.id''').splitlines())) == set(indexes)

    source.add(f'/projects/{first}/views', title=NUMBER, view_kind='list', filter={'filter': 'index = 42'})
    source.add(f'/projects/{first}/views', title=COLUMN, view_kind='kanban', bucket_configuration_mode='filter',
               filter={'filter': 'bucket_id = 1'}, bucket_configuration=[
                   {'title': 'First', 'filter': {'filter': f"title = '{LOW}'"}},
                   {'title': 'Second', 'filter': {'filter': f"title = '{HIGH}'"}},
               ])
    assert titles(source, view(source, first, NUMBER)[1]) == [HIGH]
    assert titles(source, view(source, first, COLUMN)[1]) == [HIGH]
    cases = {
        'Archive project range': (f'project_id <= {first}', {HIGH, LOW, UNNUMBERED}),
        'Archive before deleted ID': (f'id < {deleted}', {HIGH, EARLY}),
        'Archive from deleted ID': (f'id >= {deleted}', {UNNUMBERED, LATE, LOW}),
        'Archive after retained ID': (f'id > {early}', {UNNUMBERED, LATE, LOW}),
    }
    for name, (rule, expected) in cases.items():
        fid = source.add('/filters', title=name, filters={'filter': rule})
        assert titles(source, saved_view(source, fid)) == sorted(expected), name
    return first, second, deleted, dict(zip(TASK_ORDER, (high, early, unnumbered, late, low), strict=True)), cases


def check_archive(blob, first, second, deleted, old_keys, cases):
    with ZipFile(BytesIO(blob)) as archive:
        projects = json.loads(archive.read('data.json'))
        filters = json.loads(archive.read('filters.json'))
    projects = [row for row in projects if row['id'] in (first, second)]
    assert [row['id'] for row in projects] == [second, first]
    keys = {row['title']: row['id'] for project in projects for row in project['tasks']}
    assert keys == old_keys
    assert keys[EARLY] < deleted < keys[UNNUMBERED] and deleted not in keys.values()
    assert {row['title']: row['index'] for row in projects[1]['tasks']} == {HIGH: 42, LOW: 7, UNNUMBERED: 0}
    [computed] = [row for row in projects[1]['views'] if row['title'] == COLUMN]
    assert computed['filter']['filter'] == 'bucket_id = 1'
    assert {row['title']: row['filters']['filter'] for row in filters if row['title'] in cases} == {
        name: rule for name, (rule, _) in cases.items()
    }


def check_restored(target, old_keys, cases):
    failures = []

    def check(name, actual, expected):
        passed = actual == expected
        print(f'{"PASS" if passed else "FAIL"} Rust {name}'
              + ('' if passed else f' expected={expected!r} actual={actual!r}'), flush=True)
        if not passed:
            failures.append(name)

    projects = {row['title']: row['id'] for row in target('/projects')['items']}
    first, second = projects[FIRST], projects[SECOND]
    first_cards = tasks(target, f'/projects/{first}')
    second_cards = tasks(target, f'/projects/{second}')
    cards = {card['title']: card for card in first_cards + second_cards}
    check('fresh global IDs', set(old_keys.values()).isdisjoint(card['id'] for card in cards.values()), True)
    check('global task ID order', tuple(sorted(cards, key=lambda title: cards[title]['id'])), TASK_ORDER)
    check('stable positive indexes despite unnumbered card', {title: cards[title]['index'] for title in (HIGH, LOW)}, {HIGH: 42, LOW: 7})
    check('number filter still selects original card', titles(target, view(target, first, NUMBER)[1]), [HIGH])
    definition, path = view(target, first, COLUMN)
    check('computed column ID is unchanged', definition['filter']['filter'], 'bucket_id = 1')
    check('computed column selects original card', titles(target, path), [HIGH])

    for name, (_, expected) in cases.items():
        fid = -projects[name] - 1
        check(name, titles(target, saved_view(target, fid)), sorted(expected))

    follow = target.add(f'/projects/{first}/tasks', title='First task after restoring sparse indexes')
    check('next task number', target(f'/tasks/{follow}')['index'], 43)
    assert not failures, ', '.join(failures)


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
            origin, destination = user(base), user(base)
            source = site(base, *origin)
            first, second, deleted, keys, cases = fixture(source, db)
            content = download(source, origin[1]['password'])
        check_archive(content, first, second, deleted, keys, cases)
        print('PASS .81 native ZIP has inverted project traversal, sparse numbers and a deleted ID boundary', flush=True)
        with new(db, files) as base:
            target = site(base, *destination)
            upload(target, content)
            check_restored(target, keys, cases)


if __name__ == '__main__':
    main()
