"""Compare .81 and gate261 list reads on disposable copies of ATLAS."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, perf_counter, sleep

import requests

from drive_flow import legacy_backend
from notebook import browser_backend
from preview import preview_root
from restore import database, dump, out, psql, restore, verify_lab


def fixtures(db):
    projects = {}
    for code, size, index in (('ATLAS', 10000, 9007), ('ICE', 1000, 901)):
        record = out(*psql, db, '-c', f"""SELECT p.id,t.id,(
            SELECT child.id FROM tasks child WHERE child.project_id=p.id AND child.index=2
        ),(
            SELECT count(*) FROM tasks WHERE project_id=p.id AND deleted_at IS NULL
        ) FROM projects p JOIN tasks t ON t.project_id=p.id
        WHERE p.identifier='{code}' AND t.index={index} AND NOT t.done""")
        project, task, child, count = map(int, record.split('|'))
        assert count == size
        projects[code] = {'project': project, 'task': task, 'child': child}
    return projects


@contextmanager
def scale_copy(version, web, directory, archive, digest, *, analyze=True):
    with database('a' if version == 'candidate' else 'b') as db:
        restore(db, archive, digest, analyze=analyze)
        out(*psql, 'postgres', '-c', f"ALTER DATABASE {db} SET statement_timeout='30s'")
        files = directory / version
        files.mkdir()
        baseline = fixtures(db)
        service = legacy_backend(db, files) if version == 'legacy' else browser_backend(db, files, web)
        with service as origin:
            yield origin, db, baseline
        assert fixtures(db) == baseline
        # Docker may close the old Go pool just after its container exits.
        deadline = monotonic() + 5
        while monotonic() < deadline:
            active = out(*psql, 'postgres', '-c', f"SELECT count(*) FROM pg_stat_activity WHERE datname='{db}'")
            if active == '0':
                break
            sleep(0.1)


def probe(origin, version, projects):
    with requests.Session() as client:
        client.trust_env = False
        base = origin + '/api/v2'
        login = client.post(base + '/login', timeout=10, allow_redirects=False,
                            json={'username': 'mapper', 'password': os.environ['LAB_LOGIN']})
        login.raise_for_status()
        client.headers['Authorization'] = 'Bearer ' + login.json()['token']
        response = client.get(base + '/projects', params={'per_page': 50}, timeout=10, allow_redirects=False)
        response.raise_for_status()
        visible = response.json()
        if isinstance(visible, dict):
            visible = visible['items']
        for project in visible:
            identifier = project['identifier']
            if identifier not in projects:
                continue
            view = next(v for v in project['views'] if v['view_kind'] == 'list')
            assert project['id'] == projects[identifier]['project']
            task = client.get(base + f"/tasks/{projects[identifier]['task']}", timeout=10, allow_redirects=False)
            task.raise_for_status()
            query = dict(page=1, per_page=50, sort_by='position', order_by='asc', filter_timezone='GMT',
                         filter='done = false')
            path = f"/projects/{project['id']}/views/{view['id']}/tasks"
            grouped = ['subtasks', 'comment_count', 'is_unread']
            flat = grouped[1:]
            target = projects[identifier]['task']
            child = projects[identifier]['child']
            for name, expand, extra, match in (
                ('grouped', grouped, {}, None),
                ('flat', flat, {}, None),
                ('grouped-search', grouped, {'q': task.json()['title']}, target),
                ('flat-search', flat, {'q': task.json()['title']}, target),
                ('child without matching parent', grouped, {'filter': 'index = 2 && done = false'}, child),
            ):
                start = perf_counter()
                response = client.get(base + path, params={**query, 'expand': expand, **extra}, timeout=35,
                                      allow_redirects=False)
                elapsed = (perf_counter() - start) * 1000
                try:
                    payload = response.json()
                except ValueError:
                    payload = {}
                rows = payload if isinstance(payload, list) else payload.get('items') or []
                print(json.dumps({
                    'version': version, 'project': identifier, 'mode': name, 'status': response.status_code,
                    'ms': round(elapsed, 1), 'bytes': len(response.content), 'rows': len(rows),
                    'total': payload.get('total') if isinstance(payload, dict) else response.headers.get('x-pagination-total'),
                    'code': payload.get('code') if isinstance(payload, dict) else None,
                    'target': any(item.get('id') == match for item in rows) if match is not None else None,
                }), flush=True)
                response.raise_for_status()
                if match is not None:
                    assert [item['id'] for item in rows] == [match], (version, identifier, name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('--version', choices=('legacy', 'candidate', 'both'), default='both')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    web = preview_root(args.bundle)
    versions = ('candidate', 'legacy') if args.version == 'both' else (args.version,)
    with TemporaryDirectory() as work:
        directory = Path(work)
        archive = directory / 'reference.dump'
        digest = dump('reference', archive)
        for version in versions:
            with scale_copy(version, web, directory, archive, digest) as (origin, _, projects):
                probe(origin, version, projects)


if __name__ == '__main__':
    main()
