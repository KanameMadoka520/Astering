"""Compare full and shared board descriptions on disposable, synthetic HTTP servers."""

import argparse
from collections import Counter
from dataclasses import dataclass
from fcntl import LOCK_EX, flock
from gzip import decompress
from hashlib import file_digest
from http.client import HTTPConnection
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import urlencode, urlsplit

from board_reading import seed as seed_reading
from restore import candidate_binary, created, database, dump, new, old, out, psql, restore, verify_lab


BOARD_HEADER = 'X-Astering-Board'
BOARD_VERSION = 'shared-descriptions-v1'
MARKER = 'shared_relation_descriptions'
OPT_IN = ((BOARD_HEADER, BOARD_VERSION),)
BOARD_QUERY = {'sort_by': 'position', 'order_by': 'asc',
               'expand': ['comment_count', 'is_unread'], 'per_page': 25}
LIMIT = 16 * 1024 * 1024
MISSING = object()


@dataclass
class Reply:
    data: dict | list | None
    encoding: str
    wire: int
    json_bytes: int
    vary: set[str]
    cache: str


class Client:
    def __init__(self, base, user, *, legacy=False):
        url = urlsplit(base)
        assert url.scheme == 'http' and url.path == '/api' and not (url.username or url.query or url.fragment)
        host = ip_address(url.hostname)
        assert (legacy and host.is_private and url.port == 3456) or (not legacy and host.is_loopback)
        self.host = str(host)
        self.port = url.port
        self.token = None
        self.token = self.send('/login', body={'username': user, 'password': os.environ['LAB_LOGIN']}).data['token']

    def send(self, path, *, query=None, headers=(), encoding='identity', version=2,
             method=None, body=None, status=200, label='request'):
        assert path.startswith('/') and not path.startswith('//') and '?' not in path
        assert version in (1, 2)
        target = f'/api/v{version}' + path
        if query:
            target += '?' + urlencode(query, doseq=True)
        verb = method or ('POST' if body is not None else 'GET')
        connection = HTTPConnection(self.host, self.port, timeout=30)
        try:
            connection.putrequest(verb, target, skip_accept_encoding=True)
            connection.putheader('Accept-Encoding', encoding)
            if self.token:
                connection.putheader('Authorization', 'Bearer ' + self.token)
            for name, value in headers:
                connection.putheader(name, value)
            payload = None
            if body is not None:
                payload = json.dumps(body).encode()
                connection.putheader('Content-Type', 'application/json')
                connection.putheader('Content-Length', str(len(payload)))
            connection.endheaders(payload)
            with connection.getresponse() as response:
                states = status if isinstance(status, tuple) else (status,)
                assert response.status in states, (label, verb, path, states, response.status)
                coded = response.read(LIMIT + 1)
                wire = response.getheader('Content-Encoding', 'identity').lower()
                vary = {part.strip().lower() for part in response.getheader('Vary', '').split(',')}
                cache = response.getheader('Cache-Control', '').lower()
        finally:
            connection.close()
        assert len(coded) <= LIMIT, label
        assert wire in ('identity', encoding), (label, wire, encoding)
        decoded = decompress(coded) if wire == 'gzip' else coded
        assert len(decoded) <= LIMIT, label
        return Reply(json.loads(decoded) if decoded else None, wire, len(coded), len(decoded), vary, cache)


def cards(document):
    return [card for lane in document['items'] for card in lane.get('tasks') or []]


def relations(document):
    for card in cards(document):
        for kind, group in (card.get('related_tasks') or {}).items():
            for row in group or []:
                yield card['id'], kind, row


def matches(document, task, related):
    return [row for owner, _, row in relations(document) if owner == task and row['id'] == related]


def decode(document):
    assert document.pop(MARKER, MISSING) is True
    source = {}
    for card in cards(document):
        value = card['description']
        assert isinstance(value, str)
        key = (card['id'], card['project_id'])
        assert source.setdefault(key, value) == value, 'inconsistent top-level descriptions'
    restored = Counter()
    for _, _, row in relations(document):
        if 'description' not in row:
            key = (row['id'], row['project_id'])
            assert all(type(value) is int and 0 < value < 2 ** 53 for value in key), 'unsafe omitted reference'
            assert key in source, 'omitted description has no matching task and project in this response'
            row['description'] = source[key]
            restored[row['id']] += 1
    return restored


def compare(full, actual, label, *, virtual=False):
    if virtual:
        for document in (full, actual):
            for lane in document['items']:
                # Filter-based lanes are synthesized with the server clock on every request.
                for key in ('created', 'updated'):
                    stamp = lane[key]
                    assert re.fullmatch(r'\d{4}-\d\d-\d\dT[^ ]+Z', stamp), (label, key)
                    lane[key] = '<virtual lane timestamp>'
    assert json.dumps(full, sort_keys=True) == json.dumps(actual, sort_keys=True), (label, 'responses differ')


class Checks:
    def __init__(self, evidence, backend, *, shared):
        self.evidence = evidence
        self.backend = backend
        self.shared = shared
        self.rows = []

    def pair(self, label, api, path, *, query=None, headers=(), board=OPT_IN, encoding='identity',
             virtual=False, version=2, status=200, participates=True, minimum=0):
        options = dict(query=query, encoding=encoding, version=version, status=status, label=label)
        before = api.send(path, headers=headers, **options)
        after = api.send(path, headers=(*headers, *board), **options)
        assert MARKER not in before.data, (label, 'unexpected default marker')
        opted_in = len(board) == 1 and (board[0][0].lower(), board[0][1]) == (BOARD_HEADER.lower(), BOARD_VERSION)
        active = self.shared and participates and opted_in and status == 200
        if active:
            restored = decode(after.data)
            assert sum(restored.values()) >= minimum, (label, 'expected more omitted descriptions')
        else:
            assert MARKER not in after.data, (label, 'unexpected marker')
            restored = Counter()
        if self.shared and participates and status == 200:
            for result in (before, after):
                assert BOARD_HEADER.lower() in result.vary, (label, 'board header missing from Vary')
                assert {'private', 'no-store'} <= {part.strip() for part in result.cache.split(',')}, label
        compare(before.data, after.data, label, virtual=virtual)
        row = dict(backend=self.backend, case=label, requested_encoding=encoding,
                   before_encoding=before.encoding, after_encoding=after.encoding,
                   before_wire=before.wire, after_wire=after.wire,
                   before_json=before.json_bytes, after_json=after.json_bytes,
                   saved_wire=before.wire - after.wire, saved_json=before.json_bytes - after.json_bytes,
                   omitted=sum(restored.values()))
        self.rows.append(row)
        with (self.evidence / 'samples.jsonl').open('a') as log:
            log.write(json.dumps(row, sort_keys=True) + '\n')
        print(f'{self.backend} {label} {encoding}: wire {before.wire} → {after.wire}, '
              f'JSON {before.json_bytes} → {after.json_bytes}, omitted {row["omitted"]}', flush=True)
        return before.data, restored, row


def view_path(api, project):
    view = next(view for view in api.send(f'/projects/{project}').data['views'] if view['view_kind'] == 'kanban')
    return f'/projects/{project}/views/{view["id"]}', view['default_bucket_id']


def atlas_path(api):
    project = next(project for project in api.send('/projects', query={'per_page': 50}).data['items']
                   if project['identifier'] == 'ATLAS')
    return view_path(api, project['id'])[0] + '/buckets/tasks'


INVALID_BOARD_HEADERS = (
    ('unknown', ((BOARD_HEADER, 'shared-descriptions-v2'),)),
    ('blank', ((BOARD_HEADER, ''),)),
    ('doubled', (*OPT_IN, ('x-astering-board', BOARD_VERSION))),
    ('known-then-unknown', (*OPT_IN, (BOARD_HEADER, 'unknown'))),
    ('unknown-then-known', ((BOARD_HEADER, 'unknown'), *OPT_IN)),
    ('comma-list', ((BOARD_HEADER, f'{BOARD_VERSION}, {BOARD_VERSION}'),)),
)


def legacy(base, checks):
    api = Client(base, 'mapper', legacy=True)
    version = api.send('/info').data['version']
    assert version.endswith('aster.81'), 'the .81 baseline image has changed'
    path = atlas_path(api)
    query = {**BOARD_QUERY, 'filter': 'done = true'}
    full, _, _ = checks.pair('atlas-html', api, path, query=query, encoding='gzip')
    assert cards(full) and list(relations(full)), '.81 comparison did not cover any relation'
    checks.pair('atlas-markdown', api, path, query={**query, 'format': 'markdown'})
    for label, headers in INVALID_BOARD_HEADERS:
        checks.pair(label, api, path, query=query, board=headers)
    return version


def scale(base, api, checks):
    seed_reading(base.removesuffix('/api'))
    path = atlas_path(api)
    html, omitted, raw = checks.pair('atlas-html', api, path, query=BOARD_QUERY, minimum=100)
    assert len(html['items']) == 30 and len(cards(html)) == 750
    assert all(len(lane['tasks']) == 25 and lane['count'] > 25 for lane in html['items'])
    compressed, gzip_omitted, zipped = checks.pair('atlas-html', api, path, query=BOARD_QUERY,
                                                  encoding='gzip', minimum=100)
    compare(html, compressed, 'ATLAS identity and gzip')
    assert zipped['before_encoding'] == zipped['after_encoding'] == 'gzip'
    assert raw['before_json'] == zipped['before_json'] and raw['after_json'] == zipped['after_json']
    if checks.shared:
        assert omitted == gzip_omitted and max(omitted.values()) == 100
        assert raw['before_json'] - raw['after_json'] > 1_500_000, 'ATLAS duplicate HTML persists'


def small_projects(owner, editor, db):
    source = owner.send('/projects', body={'title': 'Board descriptions source'}, status=201).data['id']
    foreign = editor.send('/projects', body={'title': 'Board descriptions foreign'}, status=201).data['id']
    owner.send(f'/projects/{source}/users', body={'username': 'editor', 'permission': 0}, status=201)
    editor.send(f'/projects/{foreign}/users', body={'username': 'mapper', 'permission': 0}, status=201)
    path, bucket = view_path(owner, source)

    def task(api, project, title, description, **fields):
        return api.send(f'/projects/{project}/tasks', status=201,
                        body=dict(title=title, description=description, **fields)).data['id']

    anchor = task(owner, source, 'Board fixture anchor', '<h3>Board fixture anchor</h3><p>Survey notes.</p>',
                  bucket_id=bucket)
    child = task(owner, source, 'Board fixture child', '<p>Child body with <strong>detail</strong>.</p>',
                 bucket_id=bucket)
    blank = task(owner, source, 'Board fixture empty body', '', bucket_id=bucket)
    paragraph = task(owner, source, 'Board fixture empty paragraph', '<p></p>', bucket_id=bucket)
    remote = task(editor, foreign, 'Board fixture separate project', '<p>Foreign access sentinel.</p>')
    for other, kind in ((child, 'subtask'), (blank, 'related'), (paragraph, 'blocking'), (remote, 'related')):
        owner.send(f'/tasks/{anchor}/relations', status=201, body={'other_task_id': other, 'relation_kind': kind})
    view = int(path.rsplit('/', 1)[1])
    positions = ', '.join(f'({int(task_id)}, {view}, {position})'
                          for position, task_id in enumerate((anchor, child, blank, paragraph), 1))
    assert db in created
    assert out(*psql, db, '-c', f'''
      WITH placed AS (
        INSERT INTO task_positions (task_id, project_view_id, position) VALUES {positions}
        ON CONFLICT (task_id, project_view_id) DO UPDATE SET position=EXCLUDED.position RETURNING 1
      ) SELECT count(*) FROM placed
    ''') == '4'

    overlap = owner.send(f'/projects/{source}/views', status=201, body={
        'title': 'Board descriptions overlap', 'view_kind': 'kanban', 'bucket_configuration_mode': 'filter',
        'bucket_configuration': [
            {'title': 'First match', 'filter': {'filter': 'done = false'}},
            {'title': 'Second match', 'filter': {'filter': 'done = false || done = true'}},
        ],
    }).data['id']
    saved = owner.send('/filters', status=201, body={
        'title': 'Board descriptions across projects', 'filters': {'filter': f'project = {source} || project = {foreign}'},
    }).data['id']
    return (path, f'/projects/{source}/views/{overlap}/buckets/tasks',
            view_path(owner, -saved - 1)[0] + '/buckets/tasks', anchor, child, blank, paragraph, remote, foreign)


def small_cases(base, owner, checks, db):
    editor = Client(base, 'editor')
    visitor = Client(base, 'visitor')
    path, overlap, saved, anchor, child, blank, paragraph, remote, foreign = small_projects(owner, editor, db)
    board = path + '/buckets/tasks'
    html, omitted, _ = checks.pair('manual-html', owner, board, query=BOARD_QUERY, minimum=2)
    assert matches(html, anchor, blank)[0]['description'] == ''
    assert matches(html, anchor, paragraph)[0]['description'] == '<p></p>'
    assert 'Foreign access sentinel' in matches(html, anchor, remote)[0]['description']
    assert remote not in {card['id'] for card in cards(html)} and remote not in omitted and blank not in omitted
    if checks.shared:
        assert {anchor, child, paragraph} <= omitted.keys()

    markdown, md_omitted, _ = checks.pair('manual-markdown-query', owner, board,
                                         query={**BOARD_QUERY, 'format': 'markdown'}, minimum=2)
    via_header, _, _ = checks.pair('manual-markdown-header', owner, board, query=BOARD_QUERY,
                                    headers=(('X-Vikunja-Format', 'markdown'),), encoding='gzip', minimum=2)
    compare(markdown, via_header, 'Markdown query and request header')
    assert 'Board fixture anchor' in matches(markdown, child, anchor)[0]['description']
    assert '<h3>' not in matches(markdown, child, anchor)[0]['description']
    assert matches(markdown, anchor, paragraph)[0]['description'] == ''
    assert md_omitted == omitted, 'Markdown representation changed which stored descriptions were omitted'

    first, first_omitted, _ = checks.pair('manual-page-1', owner, board, query={**BOARD_QUERY, 'per_page': 1})
    later, later_omitted, _ = checks.pair('manual-page-2', owner, board,
                                          query={**BOARD_QUERY, 'per_page': 1, 'page': 2})
    assert [card['id'] for card in cards(first)] == [anchor]
    assert [card['id'] for card in cards(later)] == [child]
    assert matches(first, anchor, child)[0]['description'] and matches(later, child, anchor)[0]['description']
    assert not first_omitted and not later_omitted
    only, only_omitted, _ = checks.pair('filtered-query', owner, board,
                                        query={**BOARD_QUERY, 'filter': f'id = {anchor}'})
    assert [card['id'] for card in cards(only)] == [anchor] and not only_omitted
    empty, _, _ = checks.pair('empty-result', owner, board, query={**BOARD_QUERY, 'filter': 'id = 0'})
    assert not cards(empty)

    overlapping, _, _ = checks.pair('overlapping-virtual-lanes', owner, overlap,
                                     query=BOARD_QUERY, virtual=True, minimum=4)
    copies = [(lane['id'], card['bucket_id']) for lane in overlapping['items']
              for card in lane.get('tasks') or [] if card['id'] == anchor]
    assert copies == [(0, 0), (1, 1)], 'overlap case requires a real virtual bucket zero and two copies'
    saved_full, saved_omitted, _ = checks.pair('saved-cross-project', owner, saved, query=BOARD_QUERY, minimum=4)
    assert remote in {card['id'] for card in cards(saved_full)}
    if checks.shared:
        assert saved_omitted[remote] >= 1
    checks.pair('read-only-project-member', editor, board, query=BOARD_QUERY, minimum=2)
    checks.pair('forbidden-project', visitor, board, query=BOARD_QUERY, status=403)

    for label, headers in INVALID_BOARD_HEADERS:
        checks.pair(label, owner, board, query=BOARD_QUERY, board=headers)
    checks.pair('lowercase-header', owner, board, query=BOARD_QUERY,
                board=((BOARD_HEADER.lower(), BOARD_VERSION),), minimum=2)
    checks.pair('v2-task-detail', owner, f'/tasks/{anchor}', participates=False)
    checks.pair('v2-flat-view', owner, path + '/tasks', query=BOARD_QUERY, participates=False)
    checks.pair('v1-grouped-view', owner, path + '/tasks', query=BOARD_QUERY, version=1, participates=False)

    editor.send(f'/projects/{foreign}/users/mapper', method='DELETE', status=204)
    after, _, _ = checks.pair('revoked-source-in-manual-board', owner, board, query=BOARD_QUERY, minimum=2)
    assert not matches(after, anchor, remote), 'revoked task remains in manual relations'
    assert all(row['id'] != remote for _, _, row in relations(after))
    filtered, _, _ = checks.pair('revoked-source-in-saved-board', owner, saved, query=BOARD_QUERY, minimum=2)
    assert remote not in {card['id'] for card in cards(filtered)}
    assert all(row['id'] != remote for _, _, row in relations(filtered))
    checks.pair('revoked-task-detail', owner, f'/tasks/{remote}', status=403, participates=False)
    visible, _, _ = checks.pair('same-edge-still-visible-to-member', editor, board,
                                query=BOARD_QUERY, minimum=2)
    assert matches(visible, anchor, remote), 'revocation removed the stored edge instead of restricting visibility'
    unsafe_ids(owner, checks, db, path, anchor)


def unsafe_ids(owner, checks, db, path, anchor):
    source, view = map(int, re.fullmatch(r'/projects/(\d+)/views/(\d+)', path).groups())
    anchor = int(anchor)
    _, bucket = view_path(owner, source)
    bucket = int(bucket)
    high = 2 ** 53
    assert float(high) == float(high + 1), 'the two IDs must collide as JavaScript numbers'
    # Reserve IDs only in this clone, leaving the sequences of the normal fixtures untouched.
    assert db in created
    high_project_task = int(out(*psql, db, '-c', f'''
      BEGIN;
      INSERT INTO projects (id, title, identifier, owner_id, created, updated)
        SELECT {high}, 'Board unsafe project', 'BOARDSAFE', owner_id, now(), now()
        FROM projects WHERE id={source};
      INSERT INTO project_ancestors (ancestor_id, project_id, depth) VALUES ({high}, {high}, 0);
      INSERT INTO tasks (id, title, description, project_id, index, created, updated, created_by_id)
        SELECT items.id, items.title, items.body, {source}, items.index, now(), now(), p.owner_id
        FROM (VALUES
          ({high}, 'Board unsafe ID first', '<p>Unsafe identifier body alpha.</p>', 101),
          ({high + 1}, 'Board unsafe ID second', '<p>Unsafe identifier body beta.</p>', 102)
        ) AS items(id, title, body, index) CROSS JOIN projects p WHERE p.id={source};
      INSERT INTO tasks (title, description, project_id, index, created, updated, created_by_id)
        SELECT 'Board unsafe project task', '<p>Unsafe project body.</p>', id, 1, now(), now(), owner_id
        FROM projects WHERE id={high};
      INSERT INTO task_buckets (task_id, bucket_id, project_view_id)
        VALUES ({high}, {bucket}, {view}), ({high + 1}, {bucket}, {view});
      INSERT INTO task_positions (task_id, project_view_id, position)
        VALUES ({high}, {view}, 101), ({high + 1}, {view}, 102);
      INSERT INTO task_relations (task_id, other_task_id, relation_kind, created_by_id, created)
        SELECT {anchor}, t.id, 'related', p.owner_id, now() FROM tasks t CROSS JOIN projects p
        WHERE p.id={source} AND (t.id IN ({high}, {high + 1}) OR t.project_id={high});
      COMMIT;
      SELECT id FROM tasks WHERE project_id={high}
    '''))
    assert 0 < high_project_task < high
    saved = owner.send('/filters', status=201, body={
        'title': 'Board descriptions integer range', 'filters': {'filter': f'project = {source} || project = {high}'},
    }).data['id']
    board = view_path(owner, -saved - 1)[0] + '/buckets/tasks'
    document, omitted, _ = checks.pair('unsafe-task-and-project-ids', owner, board, query=BOARD_QUERY, minimum=2)
    targets = {high, high + 1, high_project_task}
    assert targets <= {card['id'] for card in cards(document)}, 'integer-range fixtures did not reach the board'
    assert not (targets & omitted.keys()), 'a relation with an unsafe task or project ID lost its inline body'
    for task in targets:
        row, = matches(document, anchor, task)
        assert row['description'].startswith('<p>Unsafe')
    assert matches(document, anchor, high)[0]['description'] != matches(document, anchor, high + 1)[0]['description']


def candidate(base, checks, db):
    owner = Client(base, 'mapper')
    version = owner.send('/info').data['version']
    scale(base, owner, checks)
    small_cases(base, owner, checks, db)
    return version


def sha(path):
    with path.open('rb') as source:
        return file_digest(source, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', help='unused run name under ASTERING_LAB_DIR/board-descriptions')
    parser.add_argument('--target', choices=('legacy', 'candidate', 'both'), default='both')
    parser.add_argument('--expect-unshared', action='store_true',
                        help='negative control against a Rust binary that predates the opt-in')
    args = parser.parse_args()
    if not __debug__ or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,40}', args.run):
        parser.error('Use normal Python assertions and an unused lowercase run name')
    if args.target == 'legacy' and args.expect_unshared:
        parser.error('--expect-unshared applies only to the Rust candidate')

    os.umask(0o077)
    lab_dir = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    root = lab_dir / 'board-descriptions'
    root.mkdir(exist_ok=True)
    assert root.resolve(strict=True) == root
    evidence = root / args.run
    targets = ('legacy', 'candidate') if args.target == 'both' else (args.target,)
    report = {'probe_sha256': sha(Path(__file__)), 'profiles': {}}
    if 'candidate' in targets:
        report['binary_sha256'] = sha(candidate_binary())
        report['profile'] = candidate_binary().parent.name

    with (lab_dir / 'rehearsal.lock').open('a') as lock:
        flock(lock, LOCK_EX)
        verify_lab()
        evidence.mkdir()
        with TemporaryDirectory(prefix='isolated-', dir=evidence) as temp:
            folder = Path(temp)
            snapshot = folder / 'reference.dump'
            digest = dump('reference', snapshot)
            report['reference_sha256'] = digest.hex()
            for name in targets:
                files = folder / name
                files.mkdir()
                runner = old if name == 'legacy' else new
                shared = name == 'candidate' and not args.expect_unshared
                checks = Checks(evidence, name, shared=shared)
                with database('a' if name == 'legacy' else 'b') as db:
                    restore(db, snapshot, digest)
                    with runner(db, files) as base:
                        version = legacy(base, checks) if name == 'legacy' else candidate(base, checks, db)
                report['profiles'][name] = dict(version=version, expects_shared=shared, comparisons=len(checks.rows),
                                                atlas=[row for row in checks.rows if row['case'] == 'atlas-html'])
                if name == 'candidate':
                    assert sha(candidate_binary()) == report['binary_sha256'], 'candidate changed during verification'
        (evidence / 'summary.json').write_text(json.dumps(report, indent=2, sort_keys=True) + '\n')
    print('PASS board description HTTP comparisons and clone cleanup', flush=True)


if __name__ == '__main__':
    main()
