"""HTTP test transport shared by disposable .81 → Rust → .81 rehearsals."""
import os
from pathlib import Path
import tempfile
import requests
from restore import database, verify_lab, dump, restore, old, new


def clients(base, names=('mapper','reader','editor','visitor')):
    def session(name):
        client = requests.Session()
        client.trust_env = False
        result = client.post(base + '/v2/login', json={
            'username': name, 'password': os.environ['LAB_LOGIN']}, timeout=10)
        result.raise_for_status()
        client.headers['Authorization'] = 'Bearer ' + result.json()['token']
        return client

    owner, *others = map(session, names)

    def req(path, data=None, method=None, who=owner, status=200):
        method = method or ('GET' if data is None else 'POST')
        headers = {'Content-Type': 'application/json-patch+json'} if method == 'PATCH' else {}
        response = who.request(method, base + '/v2' + path, json=data, timeout=10, headers=headers)
        assert response.status_code in (status if isinstance(status, tuple) else (status,)), (
            method, path, status, response.status_code, response.text[:240])
        return response.json() if response.content else None

    return req, owner, *others


def rehearse(exercise, *, compass=False):
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'dump'
        restore(db, archive, dump('reference', archive))
        previous = []
        for app, write in [(old, True), (new, True), (old, False)]:
            if app is new and compass:
                from archive_http import cli
                cli(db, files, "migrate", "up")
            with app(db, files) as base:
                exercise(base, previous, write)
                print(app.__name__, 'passed', 'write' if write else 'reread', flush=True)
