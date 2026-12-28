"""Private push interop. Only loopback targets, blocked before any network request."""
from pathlib import Path
import os
import secrets
import tempfile
import time

from roundtrip import clients
from restore import database, dump, restore, verify_lab, new, old, out, psql

PATH = '/user/push/bark'


def check(db, files):
    synthetic = secrets.token_hex(20)
    uid = int(out(*psql, db, '-c', "SELECT id FROM users WHERE username='mapper'"))
    assert uid > 0
    first = dict(server_url='https://127.0.0.1:1', device_key=synthetic, enabled=True,
                 revision=0, scope='reminders', level='timeSensitive', preview=False, language='zh-CN')

    def request(actor, base, body=None, *, test=False, status=200, tag=None):
        path = base + '/v2' + PATH + ('/test' if test else '')
        method = 'POST' if test or body else 'GET'
        headers = {} if tag is None else {'If-Match': tag}
        response = actor.request(method, path, json=body, headers=headers, timeout=15)
        assert response.status_code == status, (method, status, response.status_code)
        assert synthetic not in response.text and 'device_key' not in response.text
        if status in (200, 201):
            assert 'no-store' in response.headers['Cache-Control']
            return response.json()

    with old(db, files) as url:
        _, account, other, _, _ = clients(url)
        assert request(account, url)['settings']['revision'] == 0
        assert request(account, url, first, status=201)['settings']['has_key']
        assert not request(other, url)['settings']['has_key']
    record = files / '.tcymc-bark' / f'{uid}.enc'
    assert synthetic.encode() not in record.read_bytes()
    # The nonexistent project must never produce a push, even though its
    # reminder was previously saved in this user's inbox.
    out(*psql, db, '-c', f"""INSERT INTO notifications(notifiable_id,name,notification,project_id,created)
        VALUES ({uid},'task.reminder','{{}}',2147483647,now()),
               ({uid},'ai.automation','{{"kind":"agent"}}',0,now()),
               ({uid},'ai.automation','{{"kind":"reminder","message":"fixture"}}',0,now())""")
    with new(db, files, bark_queue=True) as url:
        _, account, other, _, _ = clients(url)
        for _ in range(40):
            state = request(account, url)
            history = state['deliveries']
            if len(history) == 2 and history[0].get('error'):
                break
            time.sleep(.25)
        assert [d['status'] for d in history] == ['pending', 'skipped']
        assert history[1]['attempts'] == 0
        assert history[0]['attempts'] == 1 and history[0]['error'] == 'NETWORK_ERROR'
        assert state['settings']['revision'] == 1 and state['settings']['has_key']
        request(other, url, test=True, status=400)
        request(account, url, first, status=409)
        updated = {**first, 'revision': 1, 'device_key': '', 'language': 'en'}
        request(account, url, {**updated, 'server_url': 'https://127.0.0.1:2'}, status=400)
        changed = request(account, url, updated, status=201)
        assert changed['settings']['has_key'] and changed['settings']['revision'] == 2
        sealed = record.read_bytes()
        for stale in ('"1"', '"3"', 'W/"2"', '*', '2', '"1", "2"'):
            request(account, url, test=True, tag=stale, status=412)
        assert record.read_bytes() == sealed
        assert request(account, url)['deliveries'] == changed['deliveries']
        tested = request(account, url, test=True, tag='"2"', status=201)
        assert tested['deliveries'][0]['notification_id'] == 0
        assert tested['deliveries'][0]['status'] == 'failed'
        request(account, url, test=True, status=409)
        assert not request(other, url)['settings']['has_key']
        off = request(account, url, {**updated, 'enabled': False, 'revision': 2}, status=201)
        assert all(d['status'] != 'pending' for d in off['deliveries'])
        assert off['settings']['revision'] == 3
    assert synthetic.encode() not in record.read_bytes()
    with old(db, files) as url:
        _, account, other, _, _ = clients(url)
        state = request(account, url)
        assert state['settings']['revision'] == 3 and not state['settings']['enabled']
        assert state['settings']['has_key'] and state['settings']['language'] == 'en'
        assert len(state['deliveries']) == 3 and not request(other, url)['settings']['has_key']
    print('Bark roundtrip, destination separation, retries, status, ACL and redaction passed')


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path = Path(work)
        files = path/'files'
        files.mkdir()
        archive = path/'dump'
        restore(db, archive, dump('reference', archive))
        check(db, files)
