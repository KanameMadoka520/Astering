"""Check receipt-only creation URLs against disposable .81 and opt304 services."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from uuid import uuid4

from archive_http import cli
from restore import candidate_binary, compose, created, database, drive, lab, new, old, out, psql

OPT304_HASH = '1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648'
RECEIPT_TABLES = ('astering_task_creations', 'astering_note_creations', 'astering_compass_creations')
SPEC_PATHS = ('/projects/{project}/tasks', '/projects/{project}/tasks/bulk', '/notes', '/compass/spaces/{space}/entries')


def verify_network():
    # The test starts from empty databases; do not read a shared data fixture.
    pg = out(*compose, 'ps', '-q', 'db')
    assert pg and out('docker', 'network', 'inspect', '-f', '{{.Internal}}', lab['NETWORK']) == 'true'
    assert out('docker', 'inspect', '-f', '{{index .Config.Labels "com.docker.compose.project"}}', pg) == 'astering3-lab'
    assert lab['address'](pg) == os.environ['LAB_PG']


@contextmanager
def profile(name):
    previous = os.environ.get('ASTERING_TEST_PROFILE')
    os.environ['ASTERING_TEST_PROFILE'] = name
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop('ASTERING_TEST_PROFILE')
        else:
            os.environ['ASTERING_TEST_PROFILE'] = previous


def digest():
    with candidate_binary().open('rb') as binary:
        return file_digest(binary, 'sha256').hexdigest()


def snapshot(db):
    assert db in created
    return json.loads(out(*psql, db, '-c', '''SELECT json_build_object(
        'tasks', coalesce((SELECT json_agg(id ORDER BY id) FROM tasks), '[]'::json),
        'notes', coalesce((SELECT json_agg(id ORDER BY id) FROM aster_notes), '[]'::json),
        'compass', coalesce((SELECT json_agg(id ORDER BY id) FROM compass_entries), '[]'::json),
        'compass_revisions', (SELECT count(*) FROM compass_revisions)
    )'''))


def ledgers(db):
    assert db in created
    presence = {}
    for table in RECEIPT_TABLES:
        exists = out(*psql, db, '-c', f"SELECT to_regclass('public.{table}') IS NOT NULL") == 't'
        presence[table] = int(out(*psql, db, '-c', f'SELECT count(*) FROM public.{table}')) if exists else None
    return presence


def service_info(base):
    public = drive['client'](base, None)
    info = public('/info').json()
    spec = public('/openapi.json').json()['paths']
    return {
        'version': info['version'],
        'receipt_capabilities': {name: flag for name, flag in info.items() if name.endswith('_creation_receipts')},
        'creation_receipt_paths': info.get('creation_receipt_paths'),
        'separate_receipt_routes': {path: 'post' in spec.get(path + '/with-receipt', {}) for path in SPEC_PATHS},
        'receipt_path_extensions': {path: spec.get(path, {}).get('post', {}).get('x-astering-receipt-path') for path in SPEC_PATHS},
    }


def actor(base):
    public = drive['client'](base, None)
    auth = {'username': 'receipt-probe-' + uuid4().hex[:12], 'password': uuid4().hex}
    public('/register', body=dict(auth, email=auth['username'] + '@example.test'), code=201)
    token = public('/login', body=auth).json()['token']
    client = drive['client'](base, token)
    user = client('/user').json()
    assert user['id'] > 0 and not user.get('is_admin')
    return client, auth['username']


def fixtures(client):
    project = client('/projects', body={'title': 'Receipt witness project'}, code=201).json()
    project_id = project['id']
    view = next(v for v in project['views'] if v['view_kind'] == 'kanban')
    lane = client(f"/projects/{project_id}/views/{view['id']}/buckets").json()['items'][0]['id']
    space = client('/compass/spaces', body={'title': 'Receipt witness space'}, code=201).json()['id']
    tasks = f'/projects/{project_id}/tasks'

    return {
        'single': (tasks, 'tasks', 1, lambda title: {'title': title, 'bucket_id': lane}),
        'bulk': (tasks + '/bulk', 'tasks', 2, lambda title: {'tasks': [
            {'title': title + ' first', 'bucket_id': lane}, {'title': title + ' second', 'bucket_id': lane},
        ]}),
        'notes': ('/notes', 'notes', 1, lambda title: {'title': title, 'content': '<p>Receipt witness</p>', 'pinned': False}),
        'compass': (f'/compass/spaces/{space}/entries', 'compass', 1, lambda title: {
            'title': title, 'kind': 'note', 'category': 'Synthetic', 'content': '<p>Receipt witness</p>',
            'tags': [], 'pinned': False,
        }),
    }


def created_ids(case, response):
    data = response.json()
    ids = [row['id'] for row in data['tasks']] if case == 'bulk' else [data['id']]
    assert all(type(item) is int and item > 0 for item in ids)
    return ids


def legacy_probe(name, base, db, report):
    info = service_info(base)
    if name == '81':
        assert info['version'].endswith('aster.81'), info['version']
    assert not any(info['separate_receipt_routes'].values())
    cases = report[name] = {'info': info, 'before': ledgers(db), 'cases': {}}
    owner, _ = actor(base)
    for case, (path, table, count, body) in fixtures(owner).items():
        before = snapshot(db)
        before_ledgers = ledgers(db)
        protected = path + '/with-receipt'
        key = str(uuid4())
        requested = body('Guarded ' + case)
        responses = [owner(protected, body=requested, code=None, **{'Idempotency-Key': key}) for _ in range(2)]
        record = {
            'path': '/api/v2' + protected,
            'statuses': [response.status_code for response in responses],
            'content_types': [response.headers.get('Content-Type', '') for response in responses],
            'locations': [response.headers.get('Location') is not None for response in responses],
            'allow': [response.headers.get('Allow') for response in responses],
        }
        cases['cases'][case] = record
        after = snapshot(db)
        record['counts_before'] = {name: len(value) if isinstance(value, list) else value for name, value in before.items()}
        record['counts_after'] = {name: len(value) if isinstance(value, list) else value for name, value in after.items()}
        record['ledger_unchanged'] = ledgers(db) == before_ledgers
        assert after == before and record['ledger_unchanged'], (name, case, record)
        assert record['statuses'] in ([404, 404], [405, 405]) and not any(record['locations']), (name, case, record)

        # Same valid payload shape on the normal route, with an independent key.
        # Compare actual ID reuse, not simply 201, in the older Rust processes.
        control_key = str(uuid4())
        control_body = body('Ordinary ' + case)
        first = owner(path, body=control_body, code=201, **{'Idempotency-Key': control_key})
        first_ids = created_ids(case, first)
        assert len(first_ids) == count
        second = owner(path, body=control_body, code=201, **{'Idempotency-Key': control_key})
        second_ids = created_ids(case, second)
        assert len(second_ids) == count
        replay = first_ids == second_ids
        assert replay == (name == 'opt304' and case in ('notes', 'compass')), (name, case, first_ids, second_ids)
        final = snapshot(db)
        assert sorted(set(first_ids + second_ids)) == sorted(set(final[table]) - set(before[table]))
        assert len(final[table]) - len(before[table]) == count * (1 if replay else 2)
        for unaffected in {'tasks', 'notes', 'compass'} - {table}:
            assert final[unaffected] == before[unaffected]
        record['ordinary'] = {'statuses': [first.status_code, second.status_code], 'ids': [first_ids, second_ids], 'replay': replay}
        print(json.dumps({'server': name, 'case': case, **record}), flush=True)
    cases['after'] = ledgers(db)


def run(root, report):
    with database('a') as db:
        files = root / 'legacy'
        files.mkdir()
        with old(db, files) as base:
            legacy_probe('81', base, db, report)
    with profile('opt304'), database('b') as db:
        report['opt304_hash'] = digest()
        assert report['opt304_hash'] == OPT304_HASH
        files = root / 'opt304'
        files.mkdir()
        cli(db, files, 'migrate', 'init')
        cli(db, files, 'migrate', 'up')
        with new(db, files, enable_registration=True) as base:
            legacy_probe('opt304', base, db, report)
    with profile('gate317'), database('c') as db:
        report['gate317_hash'] = digest()
        files = root / 'gate317'
        files.mkdir()
        cli(db, files, 'migrate', 'init')
        cli(db, files, 'migrate', 'up')
        with new(db, files) as base:
            report['gate317_info'] = service_info(base)
            flags = report['gate317_info']['receipt_capabilities']
            assert flags.get('task_creation_receipts') is True and flags.get('automation_creation_receipts') is True
            print(json.dumps({'server': 'gate317', **report['gate317_info']}), flush=True)


def guarded_candidate(base, db, report):
    info = service_info(base)
    assert info['creation_receipt_paths'] is True
    assert info['receipt_path_extensions'] == {path: path + '/with-receipt' for path in SPEC_PATHS}
    cases = report['gate318'] = {'info': info, 'cases': {}}
    public = drive['client'](base, None)
    owner, _ = actor(base)
    reader, reader_name = actor(base)
    routes = fixtures(owner)
    foreign = fixtures(reader)
    project = routes['single'][0].removesuffix('/tasks')
    owners_tasks = project + '/tasks'
    unshared = reader(owners_tasks, code=None).status_code
    assert unshared in (403, 404)
    owner(project + '/users', body={'username': reader_name, 'permission': 0}, code=201)
    assert reader(owners_tasks).json()['items'] == []
    share = owner(project + '/shares', body={'name': 'Receipt witness guest', 'permission': 1}, code=201).json()
    token = public('/shares/' + share['hash'] + '/auth', body={}).json()['token']
    guest = drive['client'](base, token)

    def post(client, path, body, key=None):
        return client(path, body=body, code=None, **({'Idempotency-Key': key} if key is not None else {}))

    keys, task_ids = {}, []
    for case, (path, table, count, make_body) in routes.items():
        protected = path + '/with-receipt'
        requested = make_body('Guarded candidate ' + case)
        key = keys[case] = str(uuid4())
        before, receipts = snapshot(db), ledgers(db)
        anonymous = post(public, protected, requested, key).status_code
        assert anonymous == 401, (case, anonymous)
        missing = post(owner, protected, requested)
        assert missing.status_code == 400 and missing.json()['message'] == 'creation_key_required', case
        invalid = post(owner, protected, requested, 'invalid').status_code
        assert invalid == 400, (case, invalid)
        restricted = guest if case == 'notes' else reader
        denied = post(restricted, protected, requested, key).status_code
        assert denied in ((401, 403) if case == 'notes' else (403, 404)), (case, denied)
        assert snapshot(db) == before and ledgers(db) == receipts

        first = post(owner, protected, requested, key)
        second = post(owner, protected, requested, key)
        assert first.status_code == second.status_code == 201, (case, first.status_code, second.status_code)
        ids = created_ids(case, first)
        assert len(set(ids)) == count and created_ids(case, second) == ids
        final = snapshot(db)
        assert sorted(set(final[table]) - set(before[table])) == sorted(ids)
        for unaffected in {'tasks', 'notes', 'compass'} - {table}:
            assert final[unaffected] == before[unaffected]
        if case in ('single', 'bulk'):
            task_ids.extend(ids)
            for item in ids:
                assert reader(f'/tasks/{item}').json()['id'] == item
        else:
            private_path = '/notes' if case == 'notes' else '/compass/entries'
            assert reader(f'{private_path}/{ids[0]}', code=None).status_code in (403, 404)
        cases['cases'][case] = {'anonymous': anonymous, 'missing_key': missing.status_code,
                                'invalid_key': invalid, 'denied': denied, 'statuses': [201, 201], 'ids': ids}
        print(json.dumps({'server': 'gate318', 'case': case, **cases['cases'][case]}), flush=True)

    assert sorted(row['id'] for row in reader(owners_tasks).json()['items']) == sorted(task_ids)
    before, receipts = snapshot(db), ledgers(db)
    single_path, _, _, single_body = routes['single']
    bulk_path, _, _, bulk_body = routes['bulk']
    first_item = single_body('First valid row')
    outsider_item = foreign['single'][3]('Second row in a foreign column')
    mixed = post(owner, bulk_path + '/with-receipt', {'tasks': [first_item, outsider_item]}, str(uuid4()))
    assert mixed.status_code in (400, 403, 404), mixed.status_code
    single_foreign = post(owner, single_path + '/with-receipt', outsider_item, str(uuid4()))
    assert single_foreign.status_code in (400, 403, 404), single_foreign.status_code
    mismatched = post(owner, bulk_path + '/with-receipt', bulk_body('Changed intent'), keys['single'])
    assert mismatched.status_code == 409, mismatched.status_code
    assert snapshot(db) == before and ledgers(db) == receipts
    cases['project_permissions'] = {'unshared_read': unshared, 'read_only_ids': sorted(task_ids),
                                    'foreign_column_single': single_foreign.status_code,
                                    'foreign_column_bulk': mixed.status_code, 'single_key_on_bulk': mismatched.status_code}

    # A writable invitation is independently scoped. It can replay its own
    # atomic batch, and neither its membership nor its key bypasses the project.
    key = str(uuid4())
    payload = bulk_body('Writable invitation')
    added = post(guest, bulk_path + '/with-receipt', payload, key)
    replayed = post(guest, bulk_path + '/with-receipt', payload, key)
    assert added.status_code == replayed.status_code == 201
    ids = created_ids('bulk', added)
    assert len(set(ids)) == 2 and created_ids('bulk', replayed) == ids
    denied = post(guest, foreign['bulk'][0] + '/with-receipt', foreign['bulk'][3]('Outside invitation'), key)
    assert denied.status_code in (403, 404), denied.status_code
    assert sorted(set(snapshot(db)['tasks']) - set(before['tasks'])) == sorted(ids)
    cases['writable_invitation'] = {'ids': ids, 'outside_project': denied.status_code}

    scopes = cases['token_scopes'] = {}
    for mode, grant, allowed, denied_path, payload, denied_body in (
        ('single', 'create', single_path, bulk_path, single_body('Single API token'), bulk_body('Wrong single grant')),
        ('bulk', 'create_bulk', bulk_path, single_path, bulk_body('Bulk API token'), single_body('Wrong bulk grant')),
    ):
        key_record = owner('/tokens', body={
            'title': 'Receipt witness ' + mode, 'permissions': {'tasks': [grant]},
            'expires_at': (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
        }, code=201).json()
        scoped = drive['client'](base, key_record['token'])
        before, receipts = snapshot(db), ledgers(db)
        key = str(uuid4())
        denied_scope = post(scoped, denied_path + '/with-receipt', denied_body, key).status_code
        assert denied_scope in (401, 403), (mode, denied_scope)
        assert snapshot(db) == before and ledgers(db) == receipts
        first = post(scoped, allowed + '/with-receipt', payload, key)
        second = post(scoped, allowed + '/with-receipt', payload, key)
        assert first.status_code == second.status_code == 201, (mode, first.status_code, second.status_code)
        ids = created_ids(mode, first)
        assert len(set(ids)) == (1 if mode == 'single' else 2) and created_ids(mode, second) == ids
        assert sorted(set(snapshot(db)['tasks']) - set(before['tasks'])) == sorted(ids)
        scopes[mode] = {'ids': ids, 'wrong_scope': denied_scope}

    print(json.dumps({'server': 'gate318', 'project_permissions': cases['project_permissions'],
                      'writable_invitation': cases['writable_invitation'], 'token_scopes': scopes}), flush=True)


def run_candidate(root, report):
    with profile('gate318'), database('c') as db:
        report['gate318_hash'] = digest()
        cli(db, root, 'migrate', 'init')
        cli(db, root, 'migrate', 'up')
        with new(db, root, enable_registration=True) as base:
            guarded_candidate(base, db, report)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('evidence')
    parser.add_argument('--gate318', action='store_true', help='check the mounted receipt routes and their permission boundaries')
    args = parser.parse_args()
    if not re.fullmatch(r'legacy-creation-[a-z0-9][a-z0-9-]{0,40}', args.evidence):
        parser.error('expected a unique legacy-creation evidence directory')
    os.umask(0o077)
    evidence = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True) / args.evidence
    evidence.mkdir()
    report = {}
    status = 1
    try:
        verify_network()
        with TemporaryDirectory(prefix='a3-legacy-creation-') as temporary:
            chosen = run_candidate if args.gate318 else run
            chosen(Path(temporary), report)
        status = 0
    finally:
        (evidence / 'summary.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        (evidence / 'checks.exit').write_text(f'{status}\n', encoding='utf-8')
    return status


if __name__ == '__main__':
    raise SystemExit(main())
