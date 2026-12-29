"""Import the real .81 personal archive of a user who only has private notes."""
from datetime import datetime
from io import BytesIO
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from zipfile import ZipFile

from identity_contract import login, user
from note_export_content import CAPTURE, EXPORT
from restore import database, drive, dump, new, old, restore, verify_lab
from traffic_http import sql


MIGRATE = '/migration/vikunja-file'


def export(owner, password):
    owner(EXPORT + '/request', body={'password': password})
    deadline = monotonic() + 18
    while not owner(EXPORT).json():
        assert monotonic() < deadline, 'Legacy personal export timed out'
        sleep(.1)
    return owner(EXPORT + '/download', body={'password': password}).content


def client(base, credentials):
    token, _ = login(base, credentials)
    return drive['client'](base, token)


def archive_with(*names):
    blob = BytesIO()
    with ZipFile(blob, 'w') as archive:
        archive.writestr('VERSION', 'v2.7.1-aster.81')
        for name in names:
            archive.writestr(name, b'bytes-with-no-project-metadata')
    return blob.getvalue()


def upload(call, content):
    return call(MIGRATE + '/migrate', files={'import': ('archive.zip', content)}, code=None)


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
            source_id, source_credentials = user(base)
            target_id, target_credentials = user(base)
            source = client(base, source_credentials)
            # Registration seeds an Inbox. Its owner can remove it via the normal UI/API.
            [inbox] = sql(db, f'SELECT id FROM projects WHERE owner_id={source_id}').splitlines()
            removed = source(f'/projects/{int(inbox)}', method='DELETE', code=None)
            assert removed.status_code in (200, 204), removed.status_code
            assert sql(db, f'SELECT count(*) FROM projects WHERE owner_id={source_id}') == '0'
            target_projects = sql(db, f'SELECT count(*) FROM projects WHERE owner_id={target_id}')
            empty = source('/notes', body={'title': 'Only title'}, code=201).json()['id']
            recording = source('/notes', body={'title': 'Only transcription'}, code=201).json()['id']
            original = source(f'/notes/{recording}/segments/import', body=CAPTURE, code=201).json()['segment']
            content = export(source, source_credentials['password'])
        with ZipFile(BytesIO(content)) as archive:
            assert 'data.json' not in archive.namelist(), 'Legacy fixture unexpectedly has projects'
            assert archive.read(f'notes/{empty}/transcript.jsonl') == b''
            assert CAPTURE['text'].encode() in archive.read(f'notes/{recording}/transcript.jsonl')
        print('.81 emitted a valid personal ZIP without data.json, containing empty and captured notes', flush=True)
        with new(db, files) as base:
            target = client(base, target_credentials)
            assert upload(target, archive_with()).status_code == 400
            assert upload(target, archive_with('files/999')).status_code == 400
            response = upload(target, content)
            assert response.status_code == 200, (response.status_code, response.json().get('detail'))
            deadline = monotonic() + 18
            while True:
                status = target(MIGRATE + '/status').json()
                if status['id'] and not status['finished_at'].startswith('0001'):
                    assert not status['error_kind'], status['error_kind']
                    break
                assert monotonic() < deadline, 'Candidate import timed out'
                sleep(.1)
            new_empty, new_recording = map(int, sql(db, f'''SELECT id FROM aster_notes
                WHERE owner_id={target_id} ORDER BY id''').splitlines())
            assert set((new_empty, new_recording)).isdisjoint((empty, recording))
            assert sql(db, f'SELECT count(*) FROM aster_notes WHERE owner_id={source_id}') == '2'
            empty_note = target(f'/notes/{new_empty}').json()
            assert empty_note['title'] == 'Only title' and not empty_note.get('content')
            assert target(f'/notes/{new_empty}/segments').json()['items'] == []
            [restored] = target(f'/notes/{new_recording}/segments').json()['items']
            for key in ('client_id', 'text', 'recording_id', 'recording_offset_ms', 'timezone',
                        'timing_estimated', 'append_to_article', 'article_appended'):
                assert restored[key] == original[key], key
            for key in ('recording_started_at', 'captured_at'):
                assert datetime.fromisoformat(restored[key]) == datetime.fromisoformat(original[key]), key
            target(f'/notes/{recording}', code=404)
            assert sql(db, f'SELECT count(*) FROM projects WHERE owner_id={target_id}') == target_projects
        print('PASS restored both notes and full capture metadata under the target account, with no new project')


if __name__ == '__main__':
    main()
