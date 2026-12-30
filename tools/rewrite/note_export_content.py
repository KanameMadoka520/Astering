"""Compare .81 and candidate personal note exports on one isolated lab copy."""
from contextlib import contextmanager
from datetime import datetime
from io import BytesIO
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from uuid import uuid4
from zipfile import ZipFile

from archive_http import cli
from notes_contract import fixture, RESULT, SOURCE, WORK
from restore import compose, created, database, dump, lab, new, out, restore, session, verify_lab


EXPORT = '/user/export'
LEGACY_ZONE = 'Asia/Shanghai'
UNDATED = {'client_id': str(uuid4()), 'text': 'Legacy unknown capture', 'start_ms': 0, 'end_ms': 800}
CAPTURE = {
    'client_id': str(uuid4()), 'text': 'Synthetic final segment', 'start_ms': 1000,
    'end_ms': 3000, 'recording_id': str(uuid4()), 'recording_offset_ms': 1000,
    'recording_started_at': '2026-11-09T07:08:09.123Z', 'timezone': 'Asia/Shanghai',
    'timing_estimated': True, 'append_to_article': True,
}


@contextmanager
def legacy(db, files):
    assert db in created
    os.chown(files, 1000, 1000)
    instance = out(*compose, 'run', '--rm', '--pull', 'never', '--no-deps', '-d',
                   '-v', f'{files}:/rehearsal', '-e', 'ASTERING_FILES_BASEPATH=/rehearsal',
                   '-e', f'ASTERING_DATABASE_DATABASE={db}', '-e',
                   f'ASTERING_SERVICE_TIMEZONE={LEGACY_ZONE}', 'baseline')
    try:
        base = f'http://{lab["address"](instance)}:3456/api'
        lab['wait_for_service'](base)
        yield base
    finally:
        subprocess.run(['docker', 'stop', '-t', '10', instance], check=True,
                       stdout=subprocess.DEVNULL)


def data(owner, previous):
    password = {'password': os.environ['LAB_LOGIN']}
    owner(EXPORT + '/request', body=password)
    deadline = monotonic() + 18
    while True:
        status = owner(EXPORT).json()
        if status and status['id'] != previous:
            break
        assert monotonic() < deadline, 'New export was not published'
        sleep(.1)
    response = owner(EXPORT + '/download', body=password)
    assert len(response.content) == status['size']
    return status['id'], ZipFile(BytesIO(response.content))


def selection(archive, empty, live, outside, job_id, old_segment, segment_id):
    assert archive.testzip() is None
    assert not any(name.startswith(f'notes/{outside}/') for name in archive.namelist())
    empty_root = f'notes/{empty}/'
    empty_note = json.loads(archive.read(empty_root + 'note.json'))
    assert empty_note['title'] == 'Title only' and not empty_note.get('content')
    assert empty_note['segment_count'] == 0 and archive.read(empty_root + 'transcript.jsonl') == b''
    root = f'notes/{live}/'
    assert set(name for name in archive.namelist() if name.startswith(root)) == {
        root + 'note.json', root + 'transcript.jsonl', root + 'organization.json'}
    note = json.loads(archive.read(root + 'note.json'))
    assert note['content'].count(CAPTURE['text']) == 1 and note['segment_count'] == 2
    undated, segment = [json.loads(row) for row in archive.read(root + 'transcript.jsonl').splitlines()]
    assert undated['id'] == old_segment and undated['text'] == UNDATED['text']
    assert not undated.get('recording_started_at') and not undated.get('captured_at')
    assert not undated.get('recording_id') and not undated.get('timezone')
    assert not undated.get('append_to_article') and not undated.get('timing_estimated')
    for key in ('client_id', 'text', 'recording_id', 'recording_offset_ms', 'timezone',
                'timing_estimated', 'append_to_article'):
        assert segment[key] == CAPTURE[key], key
    assert segment['id'] == segment_id and segment['article_appended']
    for key, stamp in [('recording_started_at', CAPTURE['recording_started_at']),
                       ('captured_at', '2026-11-09T07:08:10.123Z')]:
        assert datetime.fromisoformat(segment[key]) == datetime.fromisoformat(stamp), key
    snapshot = json.loads(archive.read(root + 'organization.json'))
    assert snapshot['source_article'] == SOURCE and snapshot['checkpoint'] == WORK
    job = snapshot['job']
    assert job['id'] == job_id and job['result'] == RESULT and job['status'] == 'completed'
    assert 'session_id' not in job and 'owner_id' not in job
    times = {f'{kind}.{field}': value[field]
             for kind, value, fields in (
                ('empty', empty_note, ('created', 'updated')),
                ('note', note, ('created', 'updated')),
                ('unknown segment', undated, ('created',)),
                ('known segment', segment, ('created', 'recording_started_at', 'captured_at')),
                ('organization', job, ('created', 'updated')),
             ) for field in fields}
    for value in times.values():
        assert datetime.fromisoformat(value).utcoffset() is not None, 'Timestamp has no offset'
    metadata = {key: job.get(key) for key in ('connection_id', 'storage_bytes')}
    return metadata, times, set(empty_note), set(undated)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        pg = root / 'reference.dump'
        restore(db, pg, dump('reference', pg))
        with legacy(db, files) as base:
            owner = session(base, 'mapper')
            visitor = session(base, 'visitor')
            empty = owner('/notes', body={'title': 'Title only'}, code=201).json()['id']
            live = owner('/notes', body={'title': 'Capture fixture', 'content': 'Chronology'}, code=201).json()['id']
            outside = visitor('/notes', body={'title': 'Separate account'}, code=201).json()['id']
            path = f'/notes/{live}'
            undated = owner(path + '/segments', body=UNDATED, code=201).json()['id']
            segment = owner(path + '/segments/import', body=CAPTURE, code=201).json()['segment']
            job = fixture(db, path)
            previous, archive = data(owner, None)
            with archive:
                baseline, old_times, old_empty, old_undated = selection(archive, empty, live, outside, job, undated, segment['id'])
        assert baseline == {'connection_id': 'local', 'storage_bytes': len(SOURCE + WORK + RESULT)}
        print('.81: empty, ordered final segment, actual capture instant, source and checkpoint verified', flush=True)
        cli(db, files, 'migrate', 'up')
        with new(db, files) as base:
            _, archive = data(session(base, 'mapper'), previous)
            with archive:
                current, new_times, new_empty, new_undated = selection(archive, empty, live, outside, job, undated, segment['id'])
        print('Candidate: empty, final segment metadata, other-owner privacy, source and checkpoint verified', flush=True)
        shifts = [key for key, stamp in old_times.items()
                  if datetime.fromisoformat(stamp) != datetime.fromisoformat(new_times[key])]
        print('Timestamps with changed representation:',
              [key for key in old_times if old_times[key] != new_times[key]], flush=True)
        print('Timestamps with changed instant:', shifts, flush=True)
        print('Additive empty-note keys:', sorted(new_empty - old_empty), flush=True)
        print('Additive undated-segment keys:', sorted(new_undated - old_undated), flush=True)
        assert not shifts, shifts
        assert old_empty == new_empty and old_undated == new_undated
        missing = [key for key, value in baseline.items() if current[key] != value]
        assert not missing, f'Personal note organization export differs from .81: {missing}'
        print('PASS personal note export includes .81 organization metadata')


if __name__ == '__main__':
    main()
