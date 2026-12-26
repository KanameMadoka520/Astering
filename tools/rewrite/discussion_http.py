"""Cross-version comment round trips in a disposable copy of the isolated fixture."""
import time
from roundtrip import clients, rehearse


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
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
    rehearse(exercise)
