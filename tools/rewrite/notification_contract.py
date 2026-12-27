"""Private .81 and Rust inbox, feed, socket and Android grant rehearsals."""
from contextlib import contextmanager, nullcontext
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
from uuid import uuid4

import requests

from link_records import exchange
from restore import (ROOT, candidate_binary, compose, created, database, dump,
                     lab, old, out, restore, verify_lab)
from roundtrip import clients
from traffic_http import BIN, Peer, candidate, sql

INSTALL = '/user/client/notifications/token'
SNAPSHOT = '/client/notifications/snapshot'
INBOX = '/notifications'
ATOM = INBOX+'.atom'
BARK = '/user/push/bark'
MARKER = 'private-fixture'
BASIC = {'id', 'project_id', 'name', 'created_at'}
ALARM = {'reminder_key', 'reminder_trigger_at'}


@contextmanager
def boot(rust, db, files, silent=False):
    assert db in created and BIN == candidate_binary()
    if rust:
        flags = {'SERVICE_ENABLEEMAILREMINDERS': 'false'} if silent else {}
        with candidate(db, files, **flags) as base:
            yield base+'/api'
    elif not silent:
        with old(db, files) as base:
            yield base
    else:
        for path in (files, *files.rglob('*')):
            assert not path.is_symlink()
            os.chown(path, 1000, 1000)
        container = out(*compose, 'run', '--rm', '--pull', 'never', '--no-deps', '-d',
                        '-v', str(files)+':/rehearsal', '-e', 'ASTERING_FILES_BASEPATH=/rehearsal',
                        '-e', 'ASTERING_DATABASE_DATABASE='+db,
                        '-e', 'ASTERING_SERVICE_ENABLEEMAILREMINDERS=false', 'baseline')
        try:
            base = f'http://{lab["address"](container)}:3456/api'
            lab['wait_for_service'](base)
            yield base
        finally:
            sp.run(['docker', 'stop', '-t', '5', container], check=True, stdout=sp.DEVNULL)


def session(secret=None):
    client = requests.Session()
    client.trust_env = False
    if secret:
        client.headers['Authorization'] = 'Bearer '+secret
    return client


class Checks:
    def __init__(self, db, rust):
        self.db = db
        self.rust = rust
        self.uid, self.rid = map(int, sql(db, """SELECT id FROM users
            WHERE username IN ('mapper','reader') ORDER BY username""").splitlines())
        self.install = dict(installation_id=str(uuid4()), device_name='临时手机')
        self.disabled = dict(server_url='https://127.0.0.1:1', device_key='', enabled=False,
                             revision=0, scope='reminders', level='timeSensitive',
                             preview=False, language='zh-CN')
        sql(db, f"""DELETE FROM notifications WHERE notifiable_id IN ({self.uid},{self.rid});
            CREATE FUNCTION reject_notice() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'expected failure'; END; $$""")
        if rust:
            # Private copy only. Install BEFORE startup so LISTEN is active.
            migration = ROOT/'server/migrations/0004_realtime.up.sql'
            if sql(db, "SELECT to_regprocedure('astering_realtime_signal()') IS NULL") == 't':
                sql(db, 'BEGIN;\n'+migration.read_text()+'\nCOMMIT;')

    def request(self, path, body=None, method=None, status=200, *, who=None):
        verb = method or ('POST' if body is not None else 'GET')
        r = (who or self.owner).request(verb, self.base+'/v2'+path, json=body,
                                        timeout=15, allow_redirects=False)
        assert r.status_code == status, (verb, path.split('/')[1], status, r.status_code)
        if status >= 400:
            assert MARKER not in r.text and 'tk_' not in r.text
        if status == 204:
            assert not r.content
        return r

    def start(self, base, silent=False):
        self.base = base
        _, self.owner, self.reader = clients(base, ('mapper', 'reader'))
        assert self.request('/info').json()['email_reminders_enabled'] is (not silent)

    def seed(self, name, data, pid=0, uid=None):
        assert name.replace('.', '').replace('_', '').isalpha()
        encoded = json.dumps(data).replace("'", "''")
        return int(sql(self.db, f"""INSERT INTO notifications
            (name,notification,notifiable_id,project_id,created)
            VALUES('{name}','{encoded}',{uid or self.uid},{pid},now()) RETURNING id"""))

    def versions(self):
        # No credentials or bodies leave PostgreSQL. xmin changes even on a
        # write that replaces a field with its previous value.
        return sql(self.db, """SELECT id,notifiable_id,read_at,xmin FROM notifications ORDER BY id;
            SELECT id,owner_id,xmin FROM api_tokens ORDER BY id""")

    def rejected(self, table, action, *call):
        assert (table, action) in {('api_tokens', 'INSERT'), ('notifications', 'UPDATE'),
                                  ('notifications', 'DELETE')}
        before = self.versions()
        sql(self.db, f"""CREATE CONSTRAINT TRIGGER reject_notice AFTER {action} ON {table}
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE PROCEDURE reject_notice()""")
        try:
            self.request(*call, status=500)
        finally:
            sql(self.db, f'DROP TRIGGER reject_notice ON {table}')
        assert before == self.versions()

    def issue(self, schema=None):
        params = dict(self.install)
        if schema is not None:
            params['$schema'] = schema
        got = self.request(INSTALL, params, status=201)
        assert 'no-store' in got.headers['Cache-Control']
        grant = got.json()
        assert grant['scope'] == 'client:notifications_snapshot' and grant['user_id'] == self.uid
        assert grant['token_id'] > 0 and grant['token'].startswith('tk_')
        self.device = session(grant['token'])
        self.key = grant['token_id']

    def rotate(self):
        prior, keep = self.device, self.key
        self.rejected('api_tokens', 'INSERT', INSTALL, self.install)
        self.request(SNAPSHOT, who=prior)
        self.issue(schema='x')
        assert keep != self.key
        self.request(SNAPSHOT, who=prior, status=401)
        self.request(SNAPSHOT, who=self.device)
        assert sql(self.db, f"SELECT id FROM api_tokens WHERE id IN ({keep},{self.key})") == str(self.key)
        prior.close()

    def permissions(self):
        self.issue(schema=123)
        p = self.request('/projects', dict(title='Notification fixture'), status=201).json()
        self.pid = p['id']
        self.project = '/projects/'+str(self.pid)
        self.tid = self.request(self.project+'/tasks', dict(title='Active'), status=201).json()['id']
        share = self.request(self.project+'/shares', dict(name='Guest', permission=1), status=201).json()
        self.other = self.seed('account', {}, uid=self.rid)
        self.first = self.seed('account', {})
        self.path = INBOX+'/'+str(self.first)
        self.hidden = self.seed('task.created', {'task': {'title': MARKER}}, pid=-1)
        with exchange(self.base, share) as guest, session() as anon:
            before = self.versions()
            for user in (anon, guest, self.device):
                denied = 403 if user is guest else 401
                if user is not self.device:
                    self.request(SNAPSHOT, who=user, status=denied)
                for call in [(INBOX,), (INBOX, None, 'POST'), (INBOX, None, 'DELETE'),
                             (self.path, dict(read=True), 'PUT')]:
                    self.request(*call, who=user, status=denied)
                self.request(ATOM, who=user, status=401)
                # There is no stored key or enabled destination. Exercise
                # only negative authentication cases for the test route.
                for call in [(INSTALL, self.install), (BARK,), (BARK, self.disabled),
                             (BARK+'/test', None, 'POST')]:
                    self.request(*call, who=user, status=401 if self.rust else denied)
            for key in (self.other, self.hidden, 999999999):
                self.request(INBOX+'/'+str(key), dict(read=True), 'PUT', 403)
            assert self.versions() == before
        print('PASS anonymous, share, installation-only, wrong receiver and hidden rows')

    def push_revision(self, revision):
        state = self.request(BARK).json()
        settings = state['settings']
        assert settings['revision'] == revision and not settings['enabled']
        assert not settings['has_key'] and not state['deliveries']
        assert 'device_key' not in settings
        assert self.request(BARK, who=self.reader).json()['settings']['revision'] == 0

    def push(self):
        self.push_revision(0)
        self.request(BARK, self.disabled, status=201)
        self.request(BARK, self.disabled, status=409)
        self.request(BARK, dict(self.disabled, enabled=True, revision=1), status=400)
        self.push_revision(1)
        self.request(BARK, dict(self.disabled, revision=1, language='en'), status=201)
        self.push_revision(2)
        print('PASS disabled Bark revision, stale save, missing key and no deliveries')

    def validation(self):
        before = self.versions()
        for data in ([True], dict(read='true'), dict(read=True, private=1), dict(id='1'),
                     dict(notifiable_id=self.rid), dict(created='bad'), dict(name=1)):
            self.request(self.path, data, 'PUT', 422)
        for data in ([str(uuid4()), 'X'], dict(installation_id='wrong'), dict(device_name=''),
                     dict(device_name='🐦'*81), dict(unknown=1)):
            params = {**self.install, **data} if isinstance(data, dict) else data
            self.request(INSTALL, params, status=422)
        for values in [{}, dict(device_name='Phone'), dict(installation_id=self.install['installation_id']),
                       {**self.install, 'installation_id': None}, {**self.install, 'device_name': None}]:
            assert self.request(INSTALL, values, status=400).json()['code'] == 20005
        for extra in [dict(installation_id='ABCDEF01-1234-4789-9ABC-FEDCBA987654'),
                      dict(installation_id='00000000-0000-0000-0000-000000000000'),
                      dict(device_name=' 行'), dict(device_name='换\n行')]:
            err = self.request(INSTALL, {**self.install, **extra}, status=400)
            assert err.json()['code'] == 20005
        assert self.versions() == before
        self.install['device_name'] = '🐦'*80
        self.rotate()
        print('PASS schema, canonical UUID, Unicode, commit rejection and successful device swap')

    def inbox(self):
        r = self.request(INBOX)
        body = r.json()
        assert 'no-store' in r.headers['Cache-Control']
        entries = {item['id']: item for item in body['items']}
        assert body['total'] == len(entries) and self.hidden not in entries and self.other not in entries
        if self.rust:
            unread = sum(not i.get('read_at') or i['read_at'].startswith('0001') for i in entries.values())
            assert r.headers['X-Astering-Unread'] == str(unread)
        return entries

    def snapshot(self):
        entries = self.inbox()
        visible = [key for key, item in entries.items()
                   if not item.get('read_at') or item['read_at'].startswith('0001')]
        data = self.request(SNAPSHOT, who=self.device)
        assert MARKER not in data.text and 'no-store' in data.headers['Cache-Control']
        body = data.json()
        assert body['schema_version'] == 1 and body['user_id'] == self.uid
        assert body['notifications_complete'] and body['counts']['unread_notifications'] == len(visible)
        assert body['newest_notification_id'] == max(entries, default=0)
        rows = {r['id']: r for r in body['notifications']}
        assert list(rows) == visible
        assert all(BASIC <= set(item) <= BASIC | ALARM for item in rows.values())
        return rows

    def feed(self):
        with session() as anon:
            anon.auth = ('mapper', self.feed_key)
            r = self.request(ATOM, who=anon)
        assert r.headers['Content-Type'].startswith('application/atom+xml')
        return r.text

    def privacy(self):
        key = self.request('/tokens', dict(title='Feed', permissions={'feeds': ['access']},
            expires_at=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()), status=201)
        self.feed_key = key.json()['token']
        data = dict(task=dict(id=self.tid, project_id=self.pid, title='Visible task',
                              index=7, description=MARKER, attachments=[dict(name=MARKER)]),
                    project=dict(id=self.pid, title='Project', description=MARKER),
                    doer=dict(id=self.rid, username='stale', name=MARKER, email=MARKER))
        # A committed legacy-shaped row must have exactly the same projection
        # on the live stream, the list and the single-read response.
        with Peer(self.base+'/v2/ws') if self.rust else nullcontext() as peer:
            if peer:
                peer.listen(self.owner.headers['Authorization'].split()[1], 'notification.created')
            self.mentioned = self.seed('task.mentioned', dict(data, is_new=True), self.pid)
            if peer:
                event = peer.receive()
                assert event['event'] == 'notification.created'
                assert event['data'] == self.inbox()[self.mentioned]
                assert MARKER not in repr(event)
        deleted = dict(id=999999999, name=MARKER, secret=MARKER)
        orphan = self.seed('task.assigned', dict(data, doer=deleted, assignee=deleted), self.pid)
        comment = self.seed('task.comment', dict(data, mentioned=True,
                            comment=dict(id=9, task_id=self.tid, comment=MARKER)), self.pid)
        expiring = self.seed('api_token.expiring.week',
                             dict(api_token=dict(id=100, title='Warning', token=MARKER, token_hash=MARKER)))
        unknown = self.seed('extension', {'private': MARKER})
        alarm = dict(data, reminder_key='reminder:42', reminder_trigger_at='2026-03-01T10:00:00Z')
        self.reminder = self.seed('task.reminder', alarm, self.pid)
        malformed = self.seed('task.reminder', dict(alarm, reminder_key='reminder:042'), self.pid)
        legacy = self.seed('task.reminder', dict(alarm, reminder_trigger_at='1960-01-01T00:00:00Z'), self.pid)
        sql(self.db, f"UPDATE notifications SET read_at=timestamp '0001-01-01' WHERE id={self.first}")
        before = self.versions()
        seen = self.inbox()
        rows = self.snapshot()
        assert set(rows[self.reminder]) == BASIC | ALARM and rows[self.reminder]['reminder_key'] == 'reminder:42'
        assert set(rows[malformed]) == BASIC
        assert set(rows[legacy]) == (BASIC if self.rust else BASIC | {'reminder_key'})
        xml = self.feed()
        assert 'Visible task' in xml and 'Warning' in xml and (MARKER in xml) is (not self.rust)
        assert self.versions() == before
        visible = seen[self.mentioned]['notification']
        assert visible['doer']['username'] == 'reader' and MARKER not in repr(visible['doer'])
        assert visible['is_new'] and visible['task']['title'] == 'Visible task'
        assert seen[comment]['notification']['comment']['id'] == 9
        if self.rust:
            assert MARKER not in repr(seen) and seen[unknown]['notification'] == {}
            assert 'doer' not in seen[orphan]['notification']
            assert 'assignee' not in seen[orphan]['notification']
        else:
            assert MARKER in repr(seen[orphan]['notification']['doer'])
            assert MARKER in repr(seen[expiring]['notification']['api_token'])
        for key in (self.mentioned, orphan, comment, expiring, unknown, self.reminder):
            marked = self.request(INBOX+'/'+str(key), {'read': True}, 'PUT').json()
            assert marked['read'] and marked['id'] == key
            if self.rust:
                assert marked['notification'] == seen[key]['notification'] and MARKER not in repr(marked)
            elif key == self.mentioned:
                assert MARKER in repr(marked['notification']['doer'])
        assert self.mentioned not in self.snapshot()
        print('PASS historical actors, token, body, reminders, feed and read response projection')

    def access(self):
        self.request(self.project+'/users', dict(username='reader', permission=0), status=201)
        entry = self.seed('project.created', dict(project=dict(id=self.pid, title='Visible',
                                      description=MARKER)), self.pid, self.rid)
        reader_path = INBOX+'/'+str(entry)
        with session(self.request(INSTALL, self.install, status=201, who=self.reader).json()['token']) as phone:
            def check(allowed):
                page = self.request(INBOX, who=self.reader).json()
                view = self.request(SNAPSHOT, who=phone).json()
                assert (entry in [i['id'] for i in page['items']]) is allowed
                assert (entry in [i['id'] for i in view['notifications']]) is allowed
                if self.rust or not allowed:
                    assert MARKER not in repr(page)
            check(True)
            self.request(self.project+'/users/reader', method='DELETE', status=204)
            before = self.versions()
            check(False)
            self.request(reader_path, dict(read=True), 'PUT', 403, who=self.reader)
            assert self.versions() == before
        # A stale task reference must not grant access to the destination.
        pid = self.request('/projects', dict(title='Destination'), status=201).json()['id']
        moved = self.request(f'/projects/{pid}/tasks', dict(title='Moved'), status=201).json()['id']
        stale = self.seed('task.created', dict(task=dict(id=moved, project_id=self.pid, title=MARKER)),
                          self.pid)
        assert (self.inbox()[stale]['notification'] == {}) is self.rust
        project = self.seed('project.created', dict(project=dict(id=pid, title='Destination')), pid)
        assert project in self.inbox()
        self.request(f'/projects/{pid}', method='DELETE', status=204)
        assert project not in self.snapshot()
        self.request(INBOX+'/'+str(project), {'read': True}, 'PUT', 403)
        self.request(f'/tasks/{self.tid}', method='DELETE', status=204)
        assert sql(self.db, f"SELECT deleted_at IS NOT NULL FROM tasks WHERE id={self.tid}") == 't'
        assert ('Visible task' in self.feed()) is (not self.rust)
        seen = self.inbox()[self.mentioned]['notification']
        marked = self.request(INBOX+'/'+str(self.mentioned), dict(read=False), 'PUT').json()
        assert (seen == {}) is self.rust
        if self.rust:
            assert marked['notification'] == {}
        removed = self.seed('task.deleted', dict(task=dict(id=self.tid, title='Deleted',
                                                       description=MARKER)), self.pid)
        notice = self.inbox()[removed]['notification']
        assert notice['task']['title'] == 'Deleted'
        assert (MARKER in repr(notice)) is (not self.rust)
        assert 'Deleted' in self.feed()
        print('PASS project revocation, mobile, stale project, project and task deletion')

    def membership(self):
        team = self.request('/teams', dict(name='Team'), status=201).json()['id']
        target = f'/teams/{team}/members'
        self.request(target, dict(username='reader'), status=201)
        added = self.seed('team.member.added', dict(team=dict(id=team, name='Team', description=MARKER),
                          member=dict(id=self.rid), doer=dict(id=self.uid)), uid=self.rid)

        def item():
            rows = self.request(INBOX, who=self.reader).json()['items']
            return next(i['notification'] for i in rows if i['id'] == added)

        notice = item()
        assert notice['team']['name'] == 'Team' and notice['member']['id'] == self.rid
        assert (MARKER in repr(notice)) is (not self.rust)
        self.request(target+'/reader', method='DELETE', status=204)
        assert (item() == {}) is self.rust
        result = self.request(INBOX+'/'+str(added), {'read': True}, 'PUT', who=self.reader).json()
        assert result['read'] and (result['notification'] == {}) is self.rust
        print('PASS historical team membership and post-removal response')

    def transactions(self):
        def untouched():
            return sql(self.db, f"""SELECT id,xmin FROM notifications
                WHERE notifiable_id<>{self.uid} ORDER BY id""")

        def content():
            # Only synthetic fixtures in this clone, never log the payloads.
            return sql(self.db, f"""SELECT id,name,project_id,created,notification::text
                FROM notifications WHERE notifiable_id={self.uid} ORDER BY id""")

        others, initial = untouched(), content()
        call = (self.path, {'read': True, 'id': self.other, 'name': 'ignored',
                            '$schema': 'x', 'notification': [MARKER]}, 'PUT')
        self.rejected('notifications', 'UPDATE', *call)
        assert self.first in self.snapshot()
        marked = self.request(*call).json()
        assert marked['read'] and marked['id'] == self.first and marked['name'] == 'account'
        assert self.first not in self.snapshot() and MARKER not in repr(marked)
        for data in ({'read': None}, {}, {'read': False}):
            assert not self.request(self.path, data, 'PUT').json()['read']
            assert sql(self.db, f'SELECT read_at IS NULL FROM notifications WHERE id={self.first}') == 't'
        assert self.first in self.snapshot()
        self.rejected('notifications', 'UPDATE', INBOX, None, 'POST')
        assert self.first in self.snapshot()
        self.request(INBOX, method='POST')
        assert not self.snapshot() and untouched() == others and initial == content()
        assert sql(self.db, f"""SELECT bool_and(COALESCE(read_at>timestamp '0001-01-01',false)),
            bool_or(id={self.hidden}) FROM notifications WHERE notifiable_id={self.uid}""") == 't|t'
        self.rejected('notifications', 'DELETE', INBOX, None, 'DELETE')
        assert initial == content()
        self.request(INBOX, method='DELETE', status=204)
        assert not self.snapshot() and not content() and untouched() == others
        print('PASS deferred mark, mark-all and clear rejection, retry, original payloads and unrelated row versions')

    def offline(self):
        self.resume = self.seed('api_token.expiring.day', dict(api_token=dict(id=42, title='Kept')))
        assert self.resume in self.snapshot()
        self.request('/logout', {})
        self.request(SNAPSHOT, status=401)
        self.request(SNAPSHOT, who=self.device)
        sql(self.db, f'UPDATE users SET status=2 WHERE id={self.uid}')
        try:
            self.request(SNAPSHOT, who=self.device, status=401)
        finally:
            sql(self.db, f'UPDATE users SET status=0 WHERE id={self.uid}')
        self.request(SNAPSHOT, who=self.device)
        print('PASS human logout, installation independence and suspended account')

    def restart(self):
        self.push_revision(2)
        before = self.versions()
        assert self.resume in self.snapshot() and 'Kept' in self.feed()
        assert self.versions() == before
        self.rotate()
        self.request(INBOX+'/'+str(self.resume), {'read': True}, 'PUT')
        assert not self.snapshot()
        self.request('/tokens/'+str(self.key), method='DELETE', status=204)
        self.request(SNAPSHOT, who=self.device, status=401)
        self.device.close()
        print('PASS email disabled, other implementation reads old device, rotates, marks and revokes')


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work:
        root = Path(work)
        archive = root/'reference.dump'
        digest = dump('reference', archive)
        for rust, stage in [(False, 'a'), (True, 'b')]:
            files = root/stage
            files.mkdir()
            with database(stage) as db:
                restore(db, archive, digest)
                checks = Checks(db, rust)
                with boot(rust, db, files) as base:
                    checks.start(base)
                    checks.permissions()
                    checks.push()
                    checks.validation()
                    checks.privacy()
                    checks.access()
                    checks.membership()
                    checks.transactions()
                    checks.offline()
                checks.rust = not rust
                with boot(not rust, db, files, silent=True) as base:
                    checks.start(base, silent=True)
                    checks.restart()
            print('PASS', 'Rust to .81' if rust else '.81 to Rust', 'independent temporary database')


if __name__ == '__main__':
    main()
