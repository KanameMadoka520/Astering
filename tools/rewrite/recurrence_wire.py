"""Reproduce the distinction between explicit JSON Patch and the untyped array extension."""
import os
from pathlib import Path
import tempfile

from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients


def conditions(base, legacy):
    _, owner = clients(base, ('mapper',))
    url = base + '/v2/'

    def send(path, method='GET', value=None, media='application/json', status=200):
        with owner.request(method, url + path, json=value, timeout=12, allow_redirects=False,
                           headers={'Content-Type': media}) as r:
            assert r.status_code == status, (path, method, media, status, r.status_code)
            return r.json() if r.content else None

    try:
        project = send('projects', 'POST', {'title': '日程条件'}, status=201)
        task = send(f"projects/{project['id']}/tasks", 'POST',
                    dict(title='每十分钟', repeat_after=600, due_date='2028-02-01T04:00:00Z'), status=201)
        path = f"tasks/{task['id']}"
        clear = [dict(op='replace', path='/repeat_after', value=None)]
        for media in ('application/json', 'application/json; charset=utf-8'):
            before = send(path)
            send(path, 'PATCH', clear, media, 422)
            assert send(path) == before and before['repeat_after'] == 600
        explicit = 'application/json-patch+json'
        assert send(path, 'PATCH', clear, explicit)['repeat_after'] == 0
        assert send(path)['repeat_after'] == 0
        # Both endpoints acknowledge a typed zero as unchanged. Old JSON
        # Patch can additionally publish a no-op null-to-zero change.
        send(path, 'PATCH', [dict(op='replace', path='/repeat_after', value=0)], explicit, 304)
        send(path, 'PATCH', clear, explicit, 200 if legacy else 304)
        assert not send(path)['repeat_after']
        merge = 'application/merge-patch+json'
        send(path, 'PATCH', dict(repeat_after=600), merge)
        send(path, 'PATCH', dict(repeat_after=None), merge)
        assert send(path)['repeat_after'] == 0
        print('PASS explicit intervals and clears, ambiguous resets rejected without edits')
    finally:
        owner.close()


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        restore(db, root/'dump', dump('reference', root/'dump'))
        for service in (old, new):
            with service(db, files) as base:
                conditions(base, service is old)
