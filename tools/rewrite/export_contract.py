"""Private archive boundary, publication, restart and expiry on a disposable .81 DB."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
from uuid import uuid4
import zipfile

from link_records import exchange
from mail_http import Queue, Relay, ThreadingTCPServer
from notification_contract import session
from restore import (candidate_binary, created, database, dump, lab, new, old,
                     psql, restore, verify_lab)
from roundtrip import clients
from traffic_http import BIN, candidate, config, sql

STATUS = '/user/export'
REQUEST = STATUS+'/request'
DOWNLOAD = STATUS+'/download'
PRIVATE = 'other-accounts-private-note'
SHARED = 'formerly-shared-fixture'
ARTICLE = 'authorized-private-note'


def wait_for(check, reason, seconds=15):
    until = time.monotonic()+seconds
    while True:
        if result := check():
            return result
        assert time.monotonic() < until, reason
        time.sleep(.1)


@contextmanager
def serve(server):
    assert server.server_address[0] == '127.0.0.1'
    worker = Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield server.server_address[1]
    finally:
        server.shutdown()
        worker.join(timeout=5)


@contextmanager
def block_notes(db):
    assert db in created
    with sp.Popen([*psql, db], stdin=sp.PIPE, stdout=sp.PIPE, text=True) as pg:
        try:
            pg.stdin.write("""BEGIN;
                SET LOCAL statement_timeout='5s';
                SET LOCAL idle_in_transaction_session_timeout='35s';
                LOCK TABLE aster_notes IN ACCESS EXCLUSIVE MODE;
                SELECT pg_backend_pid();
            """)
            pg.stdin.flush()
            pid = int(pg.stdout.readline())
            assert pid > 0
            yield pid
        finally:
            pg.stdin.close()
            assert pg.wait(timeout=10) == 0


class Upload(BaseHTTPRequestHandler):
    """Hold a synthetic S3 PUT after ZIP completion and before database publication."""
    def log_message(self, *args):
        pass

    def do_PUT(self):
        size = int(self.headers['content-length'])
        assert 0 < size < 8*1024*1024
        assert zipfile.is_zipfile(io.BytesIO(self.rfile.read(size)))
        self.server.arrived.set()
        assert self.server.release.wait(24)
        self.send_response(503)
        self.end_headers()


class Exports:
    def __init__(self, db, files):
        assert db in created and BIN == candidate_binary()
        self.db = db
        self.files = files
        self.proof = dict(password=os.environ['LAB_LOGIN'])
        self.secret = uuid4().hex
        self.rid, self.uid = map(int, sql(db, """SELECT id FROM users
            WHERE username IN ('reader','visitor') ORDER BY username""").splitlines())
        sql(db, f"UPDATE users SET email='guest@example.test' WHERE id={self.uid}")

    def connect(self, base):
        self.base = base
        _, self.owner, self.reader = clients(base, ('visitor', 'reader'))

    def call(self, path, body=None, code=200, *, who=None, base=None, method=None):
        verb = method or ('POST' if body is not None else 'GET')
        r = (who or self.owner).request(verb, (base or self.base)+'/v2'+path,
                                       json=body, timeout=16, allow_redirects=False)
        assert r.status_code == code, (verb, path.split('/')[1], code, r.status_code)
        assert self.secret.encode() not in r.content
        if code >= 400:
            assert not r.content.startswith(b'PK') and ARTICLE.encode() not in r.content
        elif path in (STATUS, DOWNLOAD):
            assert 'no-store' in r.headers['Cache-Control']
        return r

    def status(self, who=None):
        return self.call(STATUS, who=who).json()

    def versions(self):
        return sql(self.db, """SELECT id,coalesce(export_file_id,0) FROM users ORDER BY id;
            SELECT id,xmin,size FROM files ORDER BY id;
            SELECT last_value,is_called FROM files_id_seq""")

    def ready(self, previous=None):
        def changed():
            row = self.status()
            return row if row and row['id'] != previous else None

        row = wait_for(changed, 'missing publication')
        created, expires = (datetime.fromisoformat(row[k].replace('Z', '+00:00'))
                            for k in ('created', 'expires'))
        assert expires-created == timedelta(days=7)
        assert self.status(self.reader) is None
        return row

    def archive(self, row, shared):
        r = self.call(DOWNLOAD, self.proof)
        assert r.headers['Content-Type'].startswith('application/zip')
        assert len(r.content) == row['size'] and r.content == (self.files/str(row['id'])).read_bytes()
        with zipfile.ZipFile(io.BytesIO(r.content)) as bundle:
            assert bundle.testzip() is None and bundle.read('VERSION')
            names = bundle.namelist()
            assert not any(n.startswith('/') or '..' in n.split('/') or 'bark' in n for n in names)
            assert (SHARED.encode() in bundle.read('data.json')) == shared
            data = b''.join(bundle.read(name) for name in names)
            assert ARTICLE.encode() in data
            assert PRIVATE.encode() not in data and self.secret.encode() not in data
        return r.content

    def setup(self):
        self.call('/notes', dict(title='Mine', content=ARTICLE), 201)
        self.call('/notes', dict(title='Other', content=PRIVATE), 201, who=self.reader)
        self.call('/user/push/bark', dict(enabled=False, scope='reminders', preview=False, revision=0,
            level='active', language='en', server_url='https://127.0.0.1:1', device_key=self.secret), 201)
        record = self.files/'.tcymc-bark'/f'{self.uid}.enc'
        assert self.secret.encode() not in record.read_bytes()
        project = self.call('/projects', dict(title=SHARED), 201, who=self.reader).json()['id']
        self.project = '/projects/'+str(project)
        self.call(self.project+'/users', dict(username='visitor', permission=0), 201, who=self.reader)
        key = self.call('/projects', dict(title='Export'), 201).json()['id']
        share = self.call(f'/projects/{key}/shares', dict(name='Guest', permission=1), 201).json()
        self.guest = exchange(self.base, share)
        device = dict(installation_id=str(uuid4()), device_name='Temporary')
        self.device = session(self.call('/user/client/notifications/token', device, 201).json()['token'])
        spec = dict(title='Test', permissions={'other': ['user']},
                    expires_at=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat())
        self.token = session(self.call('/tokens', spec, 201).json()['token'])

    def permissions(self, legacy):
        prior = self.versions()
        with session() as anon:
            for actor in (anon, self.guest, self.device, self.token):
                code = 403 if actor is self.guest and legacy else 401
                self.call(STATUS, code=code, who=actor)
                for path in (REQUEST, DOWNLOAD):
                    self.call(path, self.proof, code, who=actor)
        for path in (REQUEST, DOWNLOAD):
            for bad in ([self.proof['password']], dict(self.proof, user_id=self.rid),
                        dict(self.proof, id=1), dict(password=42)):
                self.call(path, bad, 422)
        self.call(DOWNLOAD, dict(password=None), 403)
        self.call(REQUEST, dict(password='incorrect'), 403)
        self.call(DOWNLOAD, self.proof, 404, who=self.reader)
        assert self.versions() == prior
        print('PASS anonymous, share, device, unrelated API credential, proof and request shape')

    def legacy(self):
        with old(self.db, self.files) as base:
            self.connect(base)
            self.setup()
            assert self.status() is None
            self.permissions(True)
            self.call(REQUEST, {**self.proof, '$schema': 1})
            self.previous = self.ready()
            self.old_id = self.previous['id']
            self.old_bytes = self.archive(self.previous, True)
            self.foreign(True)
        print('PASS .81 user archive, encrypted settings excluded and mismatched legacy pointer baseline')

    def foreign(self, legacy):
        # Deliberately break a reference in the clone, then restore it. No client
        # operation should be able to set this column directly.
        sql(self.db, f"UPDATE users SET export_file_id={self.old_id} WHERE id={self.rid}")
        try:
            assert bool(self.status(self.reader)) == legacy
            got = self.call(DOWNLOAD, self.proof, 200 if legacy else 404, who=self.reader)
            if legacy:
                assert got.content == self.old_bytes
        finally:
            sql(self.db, f"UPDATE users SET export_file_id=0 WHERE id={self.rid}")

    def available(self):
        return sql(self.db, f"SELECT pg_try_advisory_xact_lock(0,hashtext('export:{self.uid}'))") == 't'

    def idle(self):
        wait_for(self.available, 'worker did not release its account lock')
        expected = {str(self.old_id)}
        wait_for(lambda: {p.name for p in self.files.iterdir() if p.name.isdigit()} == expected,
                 'unpublished file remained')
        assert sql(self.db, 'SELECT id FROM files') == str(self.old_id)
        assert (self.files/str(self.old_id)).read_bytes() == self.old_bytes

    def blocked(self, pid):
        self.call(REQUEST, self.proof)
        query = f"""SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
                    AND wait_event_type='Lock' AND {pid}=ANY(pg_blocking_pids(pid)))"""
        wait_for(lambda: sql(self.db, query) == 't', 'worker did not reach blocked snapshot')

    def interrupted(self):
        # Never signal a PID read from the database, a file, or another test.
        env = config(self.db, self.files)
        proc = sp.Popen([BIN], env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)

        def anonymous_draft():
            for fd in Path('/proc', str(proc.pid), 'fd').iterdir():
                try:
                    if os.readlink(fd).startswith(str(self.files)+'/') and fd.stat().st_nlink == 0:
                        return True
                except FileNotFoundError:
                    pass
            return False

        try:
            base = 'http://'+env['ASTERING_SERVICE_INTERFACE']+'/api'
            lab['wait_for_service'](base)
            assert proc.poll() is None
            self.connect(base)
            with block_notes(self.db) as pid:
                self.blocked(pid)
                wait_for(anonymous_draft, 'no anonymous archive descriptor')
                proc.kill()
                assert proc.wait(timeout=10) == -9
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)
        self.idle()
        assert not any(p.name.startswith('.export-') for p in self.files.iterdir())
        print('PASS SIGKILL during active ZIP, no named draft, previous archive and lock recovery')

    def collision(self):
        number = int(sql(self.db, "SELECT last_value+1 FROM files_id_seq"))
        target = self.files/str(number)
        with target.open('xb') as f:
            f.write(b'unchanged')
        try:
            self.call(REQUEST, self.proof)
            wait_for(self.available, 'worker still busy after collision')
            assert sql(self.db, 'SELECT last_value FROM files_id_seq') == str(number)
            assert target.read_bytes() == b'unchanged'
            assert self.status()['id'] == self.old_id
        finally:
            if target.is_file() and target.read_bytes() == b'unchanged':
                target.unlink()
        self.idle()
        print('PASS pre-existing numeric file preserved on rejected publication')

    def pending(self, second, revoke):
        with block_notes(self.db) as pid:
            self.blocked(pid)
            assert self.status()['id'] == self.old_id
            before = self.versions()
            self.call(REQUEST, self.proof, 409, base=second)
            assert self.versions() == before
            if revoke:
                self.call(self.project+'/users/visitor', code=204, who=self.reader, method='DELETE')
            else:
                self.call('/logout', {})
                self.call(STATUS, code=401)
        self.idle()
        if not revoke:
            self.connect(self.base)
        assert self.status()['id'] == self.old_id
        print('PASS cross-process exclusion and abort after', 'project revocation' if revoke else 'logout')

    def reject_commit(self):
        # The sequence is not rolled back. It proves the exact failing stage.
        sql(self.db, """CREATE SEQUENCE failed_publication;
            CREATE FUNCTION reject_publication() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN PERFORM nextval('failed_publication');
                  RAISE EXCEPTION 'expected publication failure'; END; $$;
            CREATE CONSTRAINT TRIGGER reject_publication AFTER UPDATE ON users
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
            WHEN (OLD.export_file_id IS DISTINCT FROM NEW.export_file_id)
            EXECUTE PROCEDURE reject_publication()""")
        try:
            self.call(REQUEST, self.proof)
            self.idle()
            assert sql(self.db, 'SELECT is_called FROM failed_publication') == 't'
        finally:
            sql(self.db, 'DROP TRIGGER reject_publication ON users')
        assert self.status()['id'] == self.old_id
        assert self.call(DOWNLOAD, self.proof).content == self.old_bytes
        print('PASS deferred publication failure leaves existing metadata and archive intact')

    def upload_failure(self):
        with ThreadingHTTPServer(('127.0.0.1', 0), Upload) as gate, serve(gate) as port:
            gate.arrived, gate.release = Event(), Event()
            options = dict(ENDPOINT=f'http://127.0.0.1:{port}', ACCESSKEY='synthetic',
                           SECRETKEY='synthetic', USEPATHSTYLE='true', BUCKET='archive',
                           TEMPDIR=str(self.files.parent), DISABLESIGNING='true')
            storage = {'ASTERING_FILES_S3_'+k: v for k, v in options.items()}
            with new(self.db, self.files, objects=storage) as first, new(
                    self.db, self.files, objects=storage) as second:
                self.connect(first)
                try:
                    self.call(REQUEST, self.proof)
                    assert gate.arrived.wait(12)
                    before = self.versions()
                    self.call(REQUEST, self.proof, 409, base=second)
                    assert self.versions() == before
                finally:
                    gate.release.set()
                self.idle()
                assert self.status()['id'] == self.old_id
        print('PASS competing process rejected during local S3 PUT, simulated 503 and restart')

    def replace(self):
        with ThreadingTCPServer(('127.0.0.1', 0), Relay) as smtp, serve(smtp) as port:
            smtp.queue = Queue()
            with new(self.db, self.files, local_smtp=port) as first, new(self.db, self.files) as second:
                self.connect(first)
                assert self.archive(self.previous, True) == self.old_bytes
                self.permissions(False)
                self.foreign(False)
                self.collision()
                self.pending(second, True)
                self.pending(second, False)
                self.reject_commit()
                assert smtp.queue.empty()
                self.call(REQUEST, {**self.proof, '$schema': 'schema'})
                self.next = self.ready(self.old_id)
                self.next_id = self.next['id']
                self.next_bytes = self.archive(self.next, False)
                wait_for(lambda: not (self.files/str(self.old_id)).exists(), 'old archive retained')
                assert sql(self.db, 'SELECT id FROM files') == str(self.next_id)
                message = smtp.queue.get(timeout=12)
                assert message['To'].addresses[0].addr_spec == 'guest@example.test'
                text = message.get_body(preferencelist=('plain',)).get_content()
                assert '/user/export/download' in text and '7 days' in text and smtp.queue.empty()
                assert self.secret not in text and ARTICLE not in text and SHARED not in text
        print('PASS clean replacement, no private notes from others, revoked project gone, one local SMTP notice')

    def reread(self):
        with old(self.db, self.files) as base:
            self.connect(base)
            row = self.status()
            assert row['id'] == self.next_id and self.archive(row, False) == self.next_bytes
            assert self.status(self.reader) is None
            self.call(DOWNLOAD, self.proof, 404, who=self.reader)
        print('PASS .81 exact ZIP reread after Rust replacement and user isolation')

    def expiry(self):
        pointer = f"SELECT coalesce(export_file_id,0) FROM users WHERE id={self.uid}"
        item = self.files/str(self.next_id)

        def age(value):
            assert value in ('6 days 23 hours', '7 days')
            sql(self.db, f"UPDATE files SET created=now()-interval '{value}' WHERE id={self.next_id}")

        with new(self.db, self.files) as base:
            self.connect(base)
            hold = self.files/'held'
            item.rename(hold)
            try:
                self.call(DOWNLOAD, self.proof, 404)
            finally:
                hold.rename(item)
            age('6 days 23 hours')
            assert self.status()['id'] == self.next_id
            assert self.call(DOWNLOAD, self.proof).content == self.next_bytes
            age('7 days')
            assert self.status() is None
            self.call(DOWNLOAD, self.proof, 404)
            assert item.is_file() and sql(self.db, pointer) == str(self.next_id)
        with candidate(self.db, self.files, JOBS_EXPORT_EXPIRY='1') as host:
            wait_for(lambda: not item.exists(), 'expiry worker did not retire the old zip')
            self.connect(host+'/api')
            assert self.status() is None
            self.call(DOWNLOAD, self.proof, 404)
            assert sql(self.db, pointer) == '0' and not sql(self.db, 'SELECT id FROM files')
        print('PASS missing file, seven-day cutoff before cleanup, startup purge and expired download denied')


    def invalid_prior(self):
        # An inconsistent pointer must not transfer ownership or grant cleanup
        # rights. The synthetic foreign file has no other references.
        key = int(sql(self.db, f"""INSERT INTO files(name,mime,size,created,created_by_id)
            VALUES('other.zip','application/zip',8,now(),{self.rid}) RETURNING id"""))
        path = self.files/str(key)
        with path.open('xb') as f:
            f.write(b'preserve')
        sql(self.db, f"UPDATE users SET export_file_id={key} WHERE id={self.uid}")
        with new(self.db, self.files) as base:
            self.connect(base)
            assert self.status() is None
            self.call(DOWNLOAD, self.proof, 404)
            self.call(REQUEST, self.proof)
            self.ready()
        assert path.read_bytes() == b'preserve'
        assert sql(self.db, f"SELECT created_by_id FROM files WHERE id={key}") == str(self.rid)
        print('PASS inconsistent export pointer never retires an unrelated original')


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'reference.dump'
        restore(db, archive, dump('reference', archive))
        checks = Exports(db, files)
        checks.legacy()
        checks.interrupted()
        checks.upload_failure()
        checks.replace()
        checks.reread()
        checks.expiry()
        checks.invalid_prior()


if __name__ == '__main__':
    main()
