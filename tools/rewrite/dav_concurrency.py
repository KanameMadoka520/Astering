"""Exercise two CalDAV editors on disposable .81 and Rust laboratory clones."""

import argparse
from contextlib import ExitStack
from fcntl import LOCK_EX, flock
from hashlib import file_digest
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from time import sleep, time
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

import requests

from restore import candidate_binary, created, database, dump, new, old, out, psql, restore, session, verify_lab


NS = {'D': 'DAV:', 'C': 'urn:ietf:params:xml:ns:caldav', 'CS': 'http://calendarserver.org/ns/'}
XMLNS = ' '.join(f'xmlns:{prefix}="{uri}"' for prefix, uri in NS.items())
BASE_TITLE = 'Shared initial title'
BASE_BODY = 'Shared initial description'
FIRST_TITLE = 'Client A title'
FIRST_BODY = 'Client A description'
SECOND_BODY = 'Client B description'
CASES = ('full', 'sparse', 'delete', 'cross-second', 'rest')


def todo(uid, title, body):
    lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Astering Synthetic//EN', 'BEGIN:VTODO', f'UID:{uid}']
    if title is not None:
        lines.append('SUMMARY:' + title)
    lines.append('DESCRIPTION:' + body)
    return '\r\n'.join([*lines, 'END:VTODO', 'END:VCALENDAR', '']).encode()


def replace_body(document, previous):
    assert document.count(previous.encode()) == 1
    return document.replace(previous.encode(), SECOND_BODY.encode(), 1)


def item(multistatus, path):
    matches = [row for row in multistatus.findall('D:response', NS)
               if row.findtext('D:href', namespaces=NS).rstrip('/') == path.rstrip('/')]
    assert len(matches) == 1, (path, len(matches))
    return matches[0]


def property_value(row, name):
    matches = []
    for propstat in row.findall('D:propstat', NS):
        if ' 200 ' in (propstat.findtext('D:status', namespaces=NS) or ''):
            value = propstat.findtext(f'D:prop/{name}', namespaces=NS)
            if value is not None:
                matches.append(value)
    assert len(matches) == 1 and matches[0], (name, matches)
    return matches[0]


class Dav:
    def __init__(self, base, user, key, browser):
        self.origin = base.removesuffix('/api')
        origin = urlsplit(self.origin)
        assert origin.scheme == 'http' and ip_address(origin.hostname).is_private and not origin.path
        self.browser = browser
        self.browser.trust_env = False
        self.browser.auth = (user, key)

    def call(self, method, path, status, *, body=None, headers=None):
        assert path.startswith('/dav/') and not path.startswith('//')
        request = {'Depth': '0'}
        if body is not None:
            request['Content-Type'] = 'text/calendar' if method == 'PUT' else 'application/xml'
        request.update(headers or {})
        response = self.browser.request(method, self.origin + path, data=body, headers=request,
                                        allow_redirects=False, timeout=15)
        assert response.status_code == status, (method, path, status, response.status_code)
        return response

    def read(self, path):
        response = self.call('GET', path, 200)
        tag = response.headers['ETag']
        assert re.fullmatch(r'"[^"\r\n]+"', tag), 'expected a strong ETag'
        return tag, response.content

    def propfind(self, path, properties):
        body = f'<D:propfind {XMLNS}><D:prop>{properties}</D:prop></D:propfind>'.encode()
        return item(ET.fromstring(self.call('PROPFIND', path, 207, body=body).content), path)

    def report(self, collection, token=''):
        body = (f'<D:sync-collection {XMLNS}><D:sync-token>{escape(token)}</D:sync-token>'
                '<D:sync-level>1</D:sync-level><D:prop><D:getetag/><C:calendar-data/></D:prop>'
                '</D:sync-collection>').encode()
        response = ET.fromstring(self.call('REPORT', collection, 207, body=body).content)
        return response.findtext('D:sync-token', namespaces=NS), response


def state(db, project, uid):
    assert db in created and re.fullmatch(r'[a-z0-9-]+', uid)
    result = out(*psql, db, '-c', f'''
        SELECT json_build_object('id', id, 'transaction', xmin::text,
            'microseconds', (extract(epoch from updated)*1000000)::bigint,
            'deleted', deleted_at IS NOT NULL, 'title', title, 'description', description)
        FROM tasks WHERE project_id={int(project)} AND uid='{uid}'
    ''')
    return json.loads(result)


def second_of(row):
    return row['microseconds'] // 1_000_000


def seconds_tag(identifier, second):
    return f'"{identifier}-{second}"'


def member_tag(row, precise):
    second, fraction = divmod(row['microseconds'], 1_000_000)
    if precise:
        return f'"{row["id"]}-{second}.{fraction:06d}"'
    return seconds_tag(row['id'], second)


def next_second(second, offset):
    remaining = second + 1 + offset - time()
    if remaining > 0:
        sleep(remaining)


def member_metadata(dav, path, tag):
    assert dav.call('HEAD', path, 200).headers['ETag'] == tag
    assert property_value(dav.propfind(path, '<D:getetag/>'), 'D:getetag') == tag
    for method in ('GET', 'HEAD'):
        assert dav.call(method, path, 304, headers={'If-None-Match': tag}).headers['ETag'] == tag


def collection_metadata(dav, path, token, precise):
    row = dav.propfind(path, '<D:getetag/><CS:getctag/><D:sync-token/>')
    tag = property_value(row, 'CS:getctag')
    assert property_value(row, 'D:sync-token') == token
    assert property_value(row, 'D:getetag') == tag
    assert dav.read(path)[0] == tag
    assert dav.call('HEAD', path, 200).headers['ETag'] == tag
    seconds = token.removeprefix('data:,')
    if precise:
        assert re.fullmatch(re.escape(seconds[:-1]) + r'\.\d{6}"', tag)
    else:
        assert tag == seconds
    return tag


def rejected_edits(dav, path, tag, body):
    dav.call('PUT', path, 412, body=body, headers={'If-Match': tag})
    dav.call('DELETE', path, 412, headers={'If-Match': tag})


def report_change(tree, path, tag):
    row = item(tree, path)
    assert property_value(row, 'D:getetag') == tag
    return property_value(row, 'C:calendar-data')


def exercise(db, project, first, second, owner, case, *, legacy, precise):
    collection = f'/dav/projects/{project}/'
    for attempt in range(1, 6):
        uid = f'probe-{case}-{attempt}'
        path = collection + uid + '.ics'
        next_second(int(time()), .035)
        create = first.call('PUT', path, 201, body=todo(uid, BASE_TITLE, BASE_BODY), headers={'If-None-Match': '*'})
        held, snapshot = second.read(path)
        assert first.read(path) == (held, snapshot)
        before = state(db, project, uid)
        old_second = second_of(before)
        assert held == member_tag(before, precise), 'object lacks the expected ETag precision'
        if not legacy:
            assert create.headers['ETag'] == held
        initial_token, old_collection_tag = None, None
        if case == 'full':
            initial_token, tree = second.report(collection)
            assert initial_token == 'data:,' + seconds_tag(project, old_second)
            assert BASE_TITLE in report_change(tree, path, held)
            if not legacy:
                old_collection_tag = collection_metadata(second, collection, initial_token, precise)
        if case == 'cross-second':
            next_second(old_second, .08)
        update = None
        if case == 'rest':
            owner(f"/tasks/{before['id']}", method='PATCH',
                  body=[{'op': 'replace', 'path': '/title', 'value': FIRST_TITLE}],
                  **{'Content-Type': 'application/json-patch+json'})
        else:
            update = first.call('PUT', path, 201, body=todo(uid, FIRST_TITLE, FIRST_BODY), headers={'If-Match': held})
        live, payload = first.read(path)
        after = state(db, project, uid)
        assert before['transaction'] != after['transaction'] and after['title'] == FIRST_TITLE
        assert BASE_TITLE.encode() in snapshot and FIRST_TITLE.encode() in payload
        same_second = second_of(after) == old_second
        if case != 'cross-second' and not same_second:
            continue
        assert same_second == (case != 'cross-second')
        assert (live != held) == (precise or not same_second), 'unexpected ETag after the recorded write'
        assert live == member_tag(after, precise)
        if not legacy and update is not None:
            assert update.headers['ETag'] == live
        evidence = dict(attempt=attempt, tag_before=held, tag_after_a=live, before=before, after_a=after)
        if case == 'full':
            status = 200 if legacy or precise else 304
            conditional = second.call('GET', path, status, headers={'If-None-Match': held})
            if status == 200:
                assert conditional.headers['ETag'] == live and conditional.content == payload
            if not legacy:
                assert second.call('HEAD', path, status, headers={'If-None-Match': held}).headers['ETag'] == live
                member_metadata(second, path, live)
                new_collection_tag = collection_metadata(second, collection, initial_token, precise)
                assert (new_collection_tag != old_collection_tag) == precise
                evidence.update(collection_tag_before=old_collection_tag, collection_tag_after_a=new_collection_tag)
            token, report = second.report(collection, initial_token)
            assert token == initial_token and FIRST_TITLE in report_change(report, path, live)
            evidence.update(conditional_get=status, sync_token=token, report_member_tag=live)
            # The stale .81 label still matches even when B submits after A's second.
            next_second(old_second, .08)
            assert int(time()) > old_second

        stale = todo(uid, None, SECOND_BODY) if case == 'sparse' else replace_body(snapshot, BASE_BODY)
        if precise or not same_second:
            rejected_edits(second, path, held, stale)
            assert state(db, project, uid) == after
            evidence.update(stale_put_status=412, stale_delete_status=412)
        if case == 'delete':
            if precise:
                assert second.read(path) == (live, payload)
            delete_token, _ = second.report(collection)
            second.call('DELETE', path, 204, headers={'If-Match': live if precise else held})
            second.call('GET', path, 404)
            deleted = state(db, project, uid)
            assert deleted['deleted'] and deleted['title'] == FIRST_TITLE
            token, report = second.report(collection, delete_token)
            assert re.fullmatch(rf'data:,"{project}-\d+"', token)
            status = item(report, path).findtext('D:status', namespaces=NS)
            assert ' 404 ' in status
            evidence.update(second_status=204, after_b=deleted, delete_sync_token=token, report_status=status)
            return evidence

        if case == 'cross-second':
            receipt = second.call('PUT', path, 201, body=stale)
        elif precise:
            refreshed, current = second.read(path)
            assert (refreshed, current) == (live, payload)
            merged = stale if case == 'sparse' else replace_body(current, BASE_BODY if case == 'rest' else FIRST_BODY)
            receipt = second.call('PUT', path, 201, body=merged, headers={'If-Match': refreshed})
        else:
            receipt = second.call('PUT', path, 201, body=stale, headers={'If-Match': held})
        tag, document = second.read(path)
        if not legacy:
            assert receipt.headers['ETag'] == tag
        saved = state(db, project, uid)
        assert tag == member_tag(saved, precise)
        reconciled = precise and case != 'cross-second'
        title = FIRST_TITLE if case == 'sparse' or reconciled else BASE_TITLE
        assert title.encode() in document and SECOND_BODY.encode() in document
        assert saved['title'] == title and SECOND_BODY in saved['description']
        after_boundary = second_of(saved) > old_second
        if case in ('full', 'cross-second'):
            assert after_boundary
        evidence.update(second_status=201, after_b=saved, tag_after_b=tag, b_after_second=after_boundary)
        return evidence
    raise AssertionError((case, 'no same-second A update qualified in five attempts'))


def clients(base, stack):
    owner, editor = session(base, 'mapper'), session(base, 'editor')
    project = owner('/projects', body={'title': 'CalDAV revision fixture'}, code=201).json()['id']
    owner(f'/projects/{project}/users', body={'username': 'editor', 'permission': 1}, code=201)
    route = '/user/settings/token/caldav'
    peers = []
    for name, bearer in (('mapper', owner), ('editor', editor)):
        key = bearer(route, method='POST', code=201).json()['token']
        dav = Dav(base, name, key, stack.enter_context(requests.Session()))
        dav.call('OPTIONS', f'/dav/projects/{project}/', 200)
        peers.append(dav)
    return owner, project, peers


def handoff(db, old_base, new_base, stack, precise):
    owner, project, (first, _) = clients(old_base, stack)
    route = '/user/settings/token/caldav'
    key = owner(route, method='POST', code=201).json()['token']
    migrated = Dav(new_base, 'mapper', key, stack.enter_context(requests.Session()))
    uid = 'handoff'
    collection = f'/dav/projects/{project}/'
    path = collection + uid + '.ics'
    first.call('PUT', path, 201, body=todo(uid, BASE_TITLE, BASE_BODY), headers={'If-None-Match': '*'})
    cached, _ = first.read(path)
    original_token, _ = first.report(collection)
    before = state(db, project, uid)
    assert cached == member_tag(before, False)
    assert original_token == 'data:,' + seconds_tag(project, second_of(before))

    current, refreshed = migrated.read(path)
    assert current == member_tag(before, precise)
    token, report = migrated.report(collection, original_token)
    assert token == original_token and BASE_TITLE in report_change(report, path, current)
    if precise:
        rejected_edits(migrated, path, cached, todo(uid, None, SECOND_BODY))
        assert state(db, project, uid) == before
    result = migrated.call('PUT', path, 201, body=replace_body(refreshed, BASE_BODY), headers={'If-Match': current})
    latest = result.headers['ETag']
    assert migrated.read(path)[0] == latest
    token, _ = migrated.report(collection, original_token)
    read_by_legacy, report = first.report(collection, token)
    assert read_by_legacy == token
    legacy, preserved = first.read(path)
    assert SECOND_BODY in report_change(report, path, legacy) and SECOND_BODY.encode() in preserved
    if precise:
        saved = state(db, project, uid)
        rejected_edits(first, path, latest, todo(uid, None, FIRST_BODY))
        assert state(db, project, uid) == saved
    return dict(legacy_etag=cached, rust_etag=current, initial_sync_token=original_token,
                latest_sync_token=token, latest_rust_etag=latest, latest_legacy_etag=legacy,
                mismatched_etags_rejected_in_both_directions=precise)


def sha(path):
    with path.open('rb') as source:
        return file_digest(source, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', help='unused run name under ASTERING_LAB_DIR/dav-order360-concurrency')
    parser.add_argument('--seconds-control', action='store_true', help='expect the old Rust behavior (e.g. opt357)')
    args = parser.parse_args()
    if not __debug__ or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,40}', args.run):
        parser.error('Use normal Python assertions and an unused lowercase run name')

    os.umask(0o077)
    lab_dir = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    root = lab_dir / 'dav-order360-concurrency'
    root.mkdir(exist_ok=True)
    assert root.resolve(strict=True) == root
    evidence = root / args.run
    binary = candidate_binary()
    build = dict(profile=binary.parent.name, binary_sha256=sha(binary), probe_sha256=sha(Path(__file__)))
    with (lab_dir / 'rehearsal.lock').open('a') as lock:
        flock(lock, LOCK_EX)
        verify_lab()
        evidence.mkdir()
        with (
            TemporaryDirectory(prefix='disposable-', dir=evidence) as temp,
            (evidence / 'cases.jsonl').open('x') as log,
        ):
            work = Path(temp)
            snapshot = work / 'fixture.dump'
            digest = dump('reference', snapshot)
            for name, runner, phase in (('legacy', old, 'a'), ('rust', new, 'b')):
                legacy = name == 'legacy'
                files = work / name
                files.mkdir()
                with database(phase) as db, ExitStack() as stack:
                    restore(db, snapshot, digest)
                    base = stack.enter_context(runner(db, files))
                    owner, project, (first, second) = clients(base, stack)
                    version = owner('/info').json()['version']
                    assert not legacy or version.endswith('aster.81')
                    for case in CASES:
                        result = exercise(db, project, first, second, owner, case,
                                          legacy=legacy, precise=not legacy and not args.seconds_control)
                        log.write(json.dumps(dict(server=name, version=version, case=case, **result)) + '\n')
                        log.flush()
                        print(name, case, 'observed', flush=True)
            with database('c') as db, ExitStack() as stack:
                restore(db, snapshot, digest)
                bases = []
                for name, runner in (('handoff-legacy', old), ('handoff-rust', new)):
                    files = work / name
                    files.mkdir()
                    bases.append(stack.enter_context(runner(db, files)))
                result = handoff(db, *bases, stack, not args.seconds_control)
                log.write(json.dumps(dict(case='shared-database-handoff', **result)) + '\n')
                print('legacy / rust handoff observed', flush=True)
        assert sha(binary) == build['binary_sha256'], 'candidate changed during verification'
        build.update(reference_sha256=digest.hex(), seconds_control=args.seconds_control)
        (evidence / 'build.json').write_text(json.dumps(build, indent=2) + '\n')
    print('PASS CalDAV concurrency tests and clone cleanup', flush=True)


if __name__ == '__main__':
    main()
