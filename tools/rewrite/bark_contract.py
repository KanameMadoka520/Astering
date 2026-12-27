"""Recheck Bark privacy at initial reservation and retry with no public network."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from restore import created, database, dump, new, old, restore, verify_lab
from roundtrip import clients
from traffic_http import sql

PATH = '/user/push/bark'
MARKER = 'private-fixture'


class Queue:
    def __init__(self, db, files):
        assert db in created
        self.db = db
        self.files = files
        self.uid, self.rid = map(int, sql(db, """SELECT id FROM users
            WHERE username IN ('mapper','reader') ORDER BY username""").splitlines())
        self.secret = uuid4().hex
        # The transport rejects the loopback literal before building the HTTP
        # request. This is the only destination ever written in this fixture.
        self.settings = dict(enabled=True, revision=0, device_key=self.secret,
                             server_url='https://127.0.0.1:1', level='active',
                             language='zh-CN', scope='all', preview=True)

    def start(self, base):
        self.base = base
        _, self.owner, self.reader = clients(base, ('mapper', 'reader'))

    def request(self, path, body=None, code=200, *, reader=False, delete=False):
        user = self.reader if reader else self.owner
        method = 'DELETE' if delete else 'POST' if body is not None else 'GET'
        response = user.request(method, self.base+'/v2'+path, json=body,
                                allow_redirects=False, timeout=12)
        assert response.status_code == code, (method, code, response.status_code)
        if path == PATH:
            assert self.secret not in response.text and MARKER not in response.text
            assert 'device_key' not in response.text and 'no-store' in response.headers['Cache-Control']
        return response.json() if response.content else None

    def project(self, reader=False):
        return self.request('/projects', {'title': 'Temporary'}, 201, reader=reader)['id']

    def task(self, pid, reader=False):
        return self.request(f'/projects/{pid}/tasks', {'title': 'Task'}, 201, reader=reader)['id']

    def seed(self, name, pid, tid=None, *, account=None, data=None):
        assert name.replace('.', '').isalpha()
        if data is None:
            data = dict(task=dict(id=tid, project_id=pid, title='Notice', description=MARKER),
                        project=dict(id=pid, title='Project'),
                        doer=dict(id=self.rid, email=MARKER))
        payload = json.dumps(data).replace("'", "''")
        return int(sql(self.db, f"""INSERT INTO notifications
            (name,notification,notifiable_id,project_id,created)
            VALUES('{name}','{payload}',{account or self.uid},{pid},now()) RETURNING id"""))

    def versions(self):
        return sql(self.db, """SELECT id,xmin,read_at FROM notifications ORDER BY id""")

    def setup(self):
        pid = self.project()
        self.live = self.task(pid)
        removed = self.task(pid)
        self.request(f'/tasks/{removed}', code=204, delete=True)
        self.shared = self.project(reader=True)
        peer = self.task(self.shared, reader=True)
        self.request(f'/projects/{self.shared}/users', dict(username='mapper', permission=0),
                     201, reader=True)
        sql(self.db, f"DELETE FROM notifications WHERE notifiable_id IN ({self.uid},{self.rid})")
        # No worker runs while setting up the queue.
        saved = self.request(PATH, self.settings, 201)
        assert saved['settings']['revision'] == 1 and not saved['deliveries']
        self.skip = {
            'old comment': self.seed('task.comment', pid, removed),
            'old reminder': self.seed('task.reminder', pid, removed),
            'missing task': self.seed('task.created', pid, 999999999),
            'moved task': self.seed('task.created', pid, peer),
            'unresolved project': self.seed('task.reminder', -1, self.live),
            'missing team': self.seed('team.member.added', 0,
                                      data=dict(team=dict(id=999999999, name=MARKER))),
            'unknown event': self.seed('extension', 0, self.live),
        }
        self.deletion = self.seed('task.deleted', pid, removed)
        self.drop = self.seed('task.created', pid, self.live)
        self.revoke = self.seed('task.assigned', self.shared, peer)
        self.reminder = self.seed('ai.automation', 0, data=dict(kind='reminder', message=MARKER))
        self.peer = self.seed('task.created', self.shared, peer, account=self.rid)
        self.active = {self.deletion, self.drop, self.revoke, self.reminder}
        self.initial = self.versions()

    def records(self, revision=1):
        info = self.request(PATH)
        assert info['settings']['revision'] == revision
        assert info['settings']['enabled'] is (revision == 1)
        assert info['settings']['has_key']
        log = {item['notification_id']: item for item in info['deliveries']}
        assert self.peer not in log and len(info['deliveries']) == len(log)
        for label, key in self.skip.items():
            if key in log:
                assert log[key]['attempts'] == 0, (label, 'unexpected reservation')
        return log

    def wait(self, retry=False):
        deadline = time.monotonic() + (55 if retry else 16)
        pending = {self.deletion, self.reminder} if retry else self.active
        skipped = {self.drop, self.revoke} if retry else set()
        while time.monotonic() < deadline:
            log = self.records()
            if (self.active | set(self.skip.values()) <= log.keys()
                    and all(log[k]['status'] == 'skipped' for k in self.skip.values())
                    and all(log[k]['status'] == 'skipped' for k in skipped)
                    and all(log[k]['attempts'] == (2 if retry else 1)
                            and log[k]['status'] == 'pending'
                            and log[k].get('error') == 'NETWORK_ERROR' for k in pending)):
                assert all(log[k]['attempts'] == 1 and not log[k].get('error') for k in skipped)
                assert self.versions() == self.initial
                return
            time.sleep(1 if retry else .2)
        raise AssertionError('missing queue transitions')

    def invalidate(self):
        self.request(f'/tasks/{self.live}', code=204, delete=True)
        self.request(f'/projects/{self.shared}/users/mapper', code=204, delete=True, reader=True)
        self.initial = self.versions()
        self.records()

    def stop(self):
        self.request(PATH, dict(self.settings, revision=1, enabled=False, device_key=''), 201)
        assert all(item['status'] == 'skipped' for item in self.records(2).values())
        record = self.files/'.tcymc-bark'/f'{self.uid}.enc'
        data = record.read_bytes()
        assert self.secret.encode() not in data and MARKER.encode() not in data

    def run(self):
        with new(self.db, self.files) as base:
            self.start(base)
            self.setup()
        with new(self.db, self.files, bark_queue=True) as base:
            self.start(base)
            self.wait()
            assert not self.request(PATH, reader=True)['deliveries']
            print('PASS seven invalid events skipped before reservation, valid deletion and three active events')
        with new(self.db, self.files) as base:
            self.start(base)
            self.invalidate()
        with new(self.db, self.files, bark_queue=True) as base:
            self.start(base)
            self.wait(retry=True)
            print('PASS restart and retry re-check current access, deleted tasks, original deletion and reminder')
            self.stop()
        # Read the encrypted result with .81 only after disabling all sends.
        with old(self.db, self.files) as base:
            self.start(base)
            log = self.records(2)
            assert all(item['status'] == 'skipped' for item in log.values())
            assert log[self.deletion]['attempts'] == 2 and log[self.revoke]['attempts'] == 1
            assert self.versions() == self.initial
            print('PASS disabled queue, .81 reread, encrypted receipts and unchanged inbox versions')


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'reference.dump'
        restore(db, archive, dump('reference', archive))
        Queue(db, files).run()


if __name__ == '__main__':
    main()
