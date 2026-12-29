"""Restore task relations from a real .81 export using two private test accounts."""
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from zipfile import ZipFile

from identity_contract import login, user
from restore import database, dump, new, old, restore, verify_lab
from traffic_http import sql
from versions_contract import Account, Site

MIGRATE = '/migration/vikunja-file'
TITLES = ('Archive edge A', 'Archive edge B', 'Archive edge C', 'Archive edge D')
EDGES = (
    (0, 1, 'subtask', 'parenttask'),
    (2, 1, 'subtask', 'parenttask'),
    (0, 2, 'blocking', 'blocked'),
    (1, 3, 'related', 'related'),
    (2, 3, 'precedes', 'follows'),
    (3, 0, 'duplicateof', 'duplicates'),
    (3, 2, 'copiedfrom', 'copiedto'),
)


def site(base, uid, details):
    token, _ = login(base, details)
    return Site(base, Account(uid, details['username'], token))


def wait_for(reader, purpose):
    deadline = monotonic() + 18
    while True:
        ready = reader()
        if ready:
            return ready
        assert monotonic() < deadline, purpose
        sleep(.1)


def download(source, password):
    payload = {'password': password}
    source('/user/export/request', payload)
    wait_for(lambda: source('/user/export'), 'Export not published')
    return source.send('/user/export/download', payload).content


def upload(target, contents):
    target.send(MIGRATE + '/migrate', files={'import': ('archive.zip', contents)})

    def terminal():
        status = target(MIGRATE + '/status')
        return status if status['id'] and not status['finished_at'].startswith('0001') else None

    status = wait_for(terminal, 'Import not finished')
    assert not status['error_kind'], status['error_kind']


def edges(ids):
    return {(ids[a], kind, ids[b]) for a, b, kind, _ in EDGES} | {
        (ids[b], inverse, ids[a]) for a, b, _, inverse in EDGES}


def dump_edges(contents):
    with ZipFile(BytesIO(contents)) as z:
        projects = json.loads(z.read('data.json'))
    return {(task['id'], kind, other['id']) for project in projects
            for task in project.get('tasks') or []
            for kind, relations in (task.get('related_tasks') or {}).items() for other in relations}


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
            uid, origin_creds = user(base)
            target_id, target_creds = user(base)
            source = site(base, uid, origin_creds)
            p, q = (source.add('/projects', title=f'Archive edge project {side}') for side in ('P', 'Q'))
            originals = [source.add(f'/projects/{project}/tasks', title=title)
                         for project, title in zip((p, p, q, q), TITLES)]
            for a, b, kind, _ in EDGES:
                source(f'/tasks/{originals[a]}/relations',
                       {'other_task_id': originals[b], 'relation_kind': kind}, code=201)
            data = download(source, origin_creds['password'])
        assert dump_edges(data) == edges(originals)
        print('.81 archive contains both directions of all seven fixture relations', flush=True)
        with new(db, files) as base:
            target = site(base, target_id, target_creds)
            upload(target, data)
            lines = sql(db, f'''SELECT t.title,t.id FROM tasks t JOIN projects p ON p.id=t.project_id
                WHERE p.owner_id={target_id} AND p.title LIKE 'Archive edge project %' ORDER BY t.title''').splitlines()
            rows = dict(line.split('|') for line in lines)
            assert set(rows) == set(TITLES) and len(lines) == len(TITLES)
            restored = [int(rows[title]) for title in TITLES]
            assert set(restored).isdisjoint(originals)
            actual = []
            for task in restored:
                response = target(f'/tasks/{task}')
                actual.extend((task, kind, other['id']) for kind, relations in response['related_tasks'].items()
                              for other in relations)
            expected = edges(restored)
            differences = [(TITLES[restored.index(a)], kind, TITLES[restored.index(b)])
                           for a, kind, b in sorted(expected.difference(actual))]
            print('Observed relation kinds:', sorted({kind for _, kind, _ in actual}), flush=True)
            assert not differences, differences
            assert len(actual) == len(expected) and set(actual) == expected
            stored = sql(db, f'''SELECT task_id,relation_kind,other_task_id,created_by_id
                FROM task_relations WHERE task_id=ANY(ARRAY{restored}::bigint[])
                OR other_task_id=ANY(ARRAY{restored}::bigint[])''').splitlines()
            assert len(stored) == len(expected)
            decoded = set()
            for row in stored:
                left, kind, right, author = row.split('|')
                assert int(author) == target_id
                decoded.add((int(left), kind, int(right)))
            assert decoded == expected
        print('PASS all relation kinds and both parents, with exact remapped directions and no duplicate or external links')


if __name__ == '__main__':
    main()
