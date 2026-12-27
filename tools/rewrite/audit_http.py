"""Rehearse the offline audit with the real .81 serializer and temporary databases."""
import json
import os
from pathlib import Path
import subprocess as sp
import tempfile
from uuid import uuid4

from restore import (ROOT, check, created, database, dump, lab, manifest, new, old, out,
                     psql, restore, session, verify_lab, write)


def cli(db, files, *action, result=0, secret=None):
    assert db in created
    env = dict(DATABASE_URL=f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
               ASTERING_SERVICE_SECRET=secret or os.environ['LAB_SECRET'],
               ASTERING_SERVICE_PUBLICURL=lab['ORIGIN']+'/', ASTERING_FILES_BASEPATH=str(files))
    binary = ROOT/'server/target'/os.environ.get('ASTERING_TEST_PROFILE', 'debug')/'astering'
    p = sp.run([binary, 'migrate', *action], env=env, capture_output=True, timeout=90)
    for private in [env['ASTERING_SERVICE_SECRET'], os.environ['LAB_PASSWORD'], str(files),
                    'synthetic-hidden-symbol', '双语计划', 'audit-private']:
        assert private.encode() not in p.stdout+p.stderr
    assert p.returncode == result, (p.returncode, p.stderr[-200:], p.stdout[-240:])
    return p.stdout


def audit(db, files, *, clean=True, secret=None):
    data = json.loads(cli(db, files, 'audit', result=int(not clean), secret=secret))
    assert data['clean'] is clean and data['format'] == 1
    assert len(data['rows']) == 68 and data['rows']['tasks'] >= 11000
    return data


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory(prefix='astering-test-') as work, database('a') as db:
        def sql(stmt):
            assert db in created
            return out(*psql, db, '-c', stmt)
        files, archive = Path(work)/'files', Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        owner = int(sql("SELECT id FROM users WHERE username='mapper'"))
        assert owner > 0
        sp.run([ROOT/'server/target/conversations-oracle', files, 'rehearsal', str(owner)],
               check=True, env={'LAB_SECRET': os.environ['LAB_SECRET']})
        with old(db, files) as base:
            record = write(base, 'audit-private')
            pid, fid = record[1], record[5]
            save = dict(name='audit-private', request_id=uuid4().hex)
            session(base, 'mapper')(f'/projects/{pid}/versions', body=save)
        before = manifest(db, files)
        data = audit(db, files)
        assert not data['applied'] and data['rows']['project_versions'] == 1
        assert data['private']['conversations'] == data['private']['turns'] == 1
        assert data['sequences'] == 52 and len(data['sequences_sha256']) == 64
        assert len(data['records_sha256']) == 64
        originals = data['originals']
        assert originals['checked'] == 1 and originals['bytes'] == len(record[-1])
        assert len(originals['manifest_sha256']) == 64
        assert audit(db, files, clean=False, secret=uuid4().hex)['private']['unreadable']
        assert manifest(db, files) == before
        print('PASS .81 history, encrypted turn, original, 68 tables, wrong key and no mutations')

        sql(f"UPDATE projects SET title='audit-modified' WHERE id={pid}")
        changed = audit(db, files)
        assert changed['rows'] == data['rows'] and changed['records_sha256'] != data['records_sha256']
        sql(f"UPDATE projects SET title='audit-private' WHERE id={pid}")
        last, called = sql('SELECT last_value,is_called FROM public.projects_id_seq').split('|')
        assert last.isdecimal() and called in ('t','f')
        sql("SELECT nextval('public.projects_id_seq')")
        changed = audit(db, files)
        assert changed['records_sha256'] == data['records_sha256']
        assert changed['sequences_sha256'] != data['sequences_sha256']
        sql(f"SELECT setval('public.projects_id_seq',{last},'{called}'::boolean)")
        assert manifest(db, files) == before
        print('PASS distinguish equal row counts, changed content and sequence-only changes')
        original = files/str(fid)
        original.write_bytes(record[-1][::-1])
        altered = audit(db, files)['originals']
        assert altered['manifest_sha256'] != originals['manifest_sha256']
        original.unlink()
        for bad in ['missing', 'symlink', 'short', 'hardlink']:
            if bad == 'symlink':
                original.symlink_to(archive)
            elif bad == 'short':
                original.write_bytes(b'!')
            elif bad == 'hardlink':
                original.hardlink_to(archive)
            damaged = audit(db, files, clean=False)['originals']
            assert damaged['unreadable'] == 1 and not damaged['manifest_sha256']
            original.unlink(missing_ok=True)
        original.write_bytes(record[-1])
        assert audit(db, files) == data
        print('PASS explicit digest comparison, missing, symlink, length and link count')

        cli(db, files, 'up')
        upgraded = audit(db, files)
        assert upgraded['applied'] == upgraded['available'] > 0
        assert all(upgraded[k] == data[k] for k in data if k != 'applied')
        with new(db, files) as base:
            check(base, [record])
            session(base, 'mapper')(f'/projects/{pid}/versions', body={**save, 'request_id': uuid4().hex})
        assert audit(db, files)['rows']['project_versions'] == 2
        print('PASS same inventory after additive migrations and mixed .81 / Rust versions')

        sql(f"""INSERT INTO migration_status (user_id,active_user_id,started_at) VALUES ({owner},{owner},now());
            UPDATE drive_files SET purging=true WHERE file_id={fid};
            UPDATE task_attachments SET file_id=9999999 WHERE file_id={fid};
            UPDATE project_version_objects SET payload=decode('010203','hex');""")
        before = manifest(db, files)
        broken = audit(db, files, clean=False)
        assert broken['damaged_versions'] == 2
        for key in ('active_imports', 'purges_in_progress', 'missing_attachment_files'):
            assert broken['findings'][key] == 1
        assert manifest(db, files) == before
        print('PASS corrupt shared object, active jobs and orphaned attachment, no repairs')


if __name__ == '__main__':
    main()
