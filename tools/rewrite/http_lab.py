"""Authenticated .81 <-> 3.0 checks on isolated fixtures. Never point at a user database."""
from os import environ

import requests
import re

origin = environ.get("LAB_ORIGIN", "http://127.0.0.1:13457")
assert re.fullmatch(r"http://127\.0\.0\.1:[0-9]{4,5}", origin)
base = origin + "/api/v2"
database = environ['DATABASE_URL'].rsplit('/', 1)[-1]
assert re.fullmatch(r'candidate|rehearsal_[a-f0-9]{12}_[abc]', database) and environ['LAB_PG']


def client(name):
    session = requests.Session()
    session.trust_env = False
    r = session.post(base + '/login', json=dict(username=name, password=environ['LAB_LOGIN']), timeout=10)
    r.raise_for_status()
    session.headers["Authorization"] = "Bearer " + r.json()["token"]
    return session


def call(path, body=None, method=None, auth=None, status=(200, 201)):
    verb = method or ("GET" if body is None else "POST")
    r = (auth or owner).request(verb, base + path, json=body, timeout=15, allow_redirects=False)
    assert r.status_code in status, (verb, path, r.status_code)
    assert 'no-store' in {x.strip() for x in r.headers.get('Cache-Control','').split(',')}
    return r.json()


def replace(key, value):
    return [{"op": "replace", "path": "/" + key, "value": value}]


owner, reader, editor, visitor = map(client, ('mapper', 'reader', 'editor', 'visitor'))
