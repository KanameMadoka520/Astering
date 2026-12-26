"""Cross-version comment round trips in a disposable copy of the isolated fixture."""
import os
from pathlib import Path
import tempfile
import time
import requests
from restore import database, verify_lab, dump, restore, old, new


def exercise(base, previous, keep):
    def session(name):
        client = requests.Session()
        client.trust_env = False
        result = client.post(base + '/v2/login', json={
            'username': name, 'password': os.environ['LAB_LOGIN']}, timeout=10)
        result.raise_for_status()
        client.headers['Authorization'] = 'Bearer ' + result.json()['token']
        return client

    owner, reader, editor, stranger = map(session, ['mapper', 'reader', 'editor', 'visitor'])

    def req(path, data=None, method=None, who=owner, status=200):
        method = method or ('GET' if data is None else 'POST')
        headers = {'Content-Type': 'application/json-patch+json'} if method == 'PATCH' else {}
        response = who.request(method, base + '/v2' + path, json=data, timeout=10, headers=headers)
        assert response.status_code in (status if isinstance(status, tuple) else (status,)), (
            method, path, status, response.status_code, response.text[:240])
        return response.json() if response.content else None

    for one in previous:
        saved = req(one, who=reader)
        assert saved['comment'] == 'persisted' and saved['author']['username'] == 'editor'
        assert saved['reactions'] is None
        collection = req(one.rsplit('/',1)[0], who=reader)['items']
        assert collection[0]['reactions']['⭐'][0]['username'] == 'mapper'
        assert req('/comments/' + str(saved['id']) + '/reactions',who=editor)['⭐'][0]['username']=='mapper'
    if not keep:
        return
    route = '/tasks/' + str(req('/projects/9/tasks', dict(title='讨论'), status=201)['id'])
    c = route + '/comments'
    a = req(c, dict(comment='Aster'), status=201)
    assert a['author']['username'] == 'mapper'
    one = c + '/' + str(a['id'])
    assert req(c)['items'][0]['id'] == a['id']
    assert req(one, who=reader)['max_permission'] == 0
    req(c, who=stranger, status=(403,404))
    req(c, dict(comment='blocked'), who=reader, status=403)
    req(one, dict(comment='blocked'), 'PUT', editor, 403)
    req(one, None, 'DELETE', editor, 403)
    assert req(one, dict(comment='update'), 'PUT')['comment'] == 'update'
    req(one, [dict(op='replace',path='/comment',value='patched')], 'PATCH')
    assert req(one)['comment'] == 'patched'
    for path in [route+'/reactions', '/comments/'+str(a['id'])+'/reactions']:
        assert not req(path)
        data = dict(value='👍')
        req(path, data, who=reader, status=403)
        req(path, who=stranger, status=(403,404))
        req(path, data, status=201)
        assert req(path, data, status=201)['created'].startswith('0001-')
        assert len(req(path, who=editor)['👍']) == 1
        req(path+'/delete', data, who=editor)
        assert len(req(path)['👍']) == 1
        req(path+'/delete', data)
        req(path+'/delete', data)
        assert not req(path)
    # .81 persists comment timestamps with second precision. Avoid a tied order.
    time.sleep(1.05)
    b = req(c, dict(comment='persisted'), who=editor, status=201)
    saved = c + '/' + str(b['id'])
    req('/comments/'+str(b['id'])+'/reactions', dict(value='⭐'), status=201)
    req(route+'/reactions', dict(value='👍'), status=201)
    assert req(c+'?order_by=desc&per_page=1')['items'][0]['id']==b['id']
    req(saved, None, 'DELETE', status=403)
    req(one, None, 'DELETE', status=204)
    assert req(one, status=404)['code'] == 4015
    assert req(route+'/read', {}, 'PUT')['message'] == 'success'
    previous.append(saved)


if __name__ == '__main__':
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
            with app(db, files) as base:
                exercise(base, previous, write)
                print(app.__name__, 'passed', 'write' if write else 'reread', flush=True)
