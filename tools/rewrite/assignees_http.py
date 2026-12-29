"""Assignment parity and all-or-nothing replacement across isolated server upgrades."""
from legacy_task_clock import legacy_task_clock
from roundtrip import clients, rehearse


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
    users = [req('/user',who=s)['id'] for s in (owner, reader, editor, stranger)]
    me, viewer, writer, outside = users

    def ids(path):
        result = req(path, who=reader)
        assert all(not u.get('email') for u in result['items'])
        return sorted(u['id'] for u in result['items'])

    def group(*people):
        return dict(assignees=[dict(id=u) for u in people])

    for path in previous:
        assert ids(path) == sorted([me, writer])
        assert ids(path + '?q=edit') == [writer]
    if not keep:
        return
    task = req('/projects/9/tasks', dict(title='交接记录'), status=201)
    route = '/tasks/' + str(task['id'])
    path = route + '/assignees'
    bulk = path + '/bulk'
    assert not ids(path)
    req(path, who=stranger, status=(403,404))
    req(path, dict(user_id=viewer), who=reader, status=403)
    with legacy_task_clock(base, task['id']) as clock:
        with clock(1):
            assert req(path, dict(user_id=viewer), who=editor, status=201)['user_id'] == viewer
        assert req(path, dict(user_id=viewer), status=400)['code'] == 4021
        assert req(path, dict(user_id=outside), status=403)['code'] == 7003
        assert req(path, dict(user_id=999999), status=404)['code'] == 1005
        req(bulk, group(writer, me, outside),'PUT',status=403)
        assert ids(path) == [viewer]
        req(bulk, group(writer, me),'PUT',who=reader,status=403)
        with clock(2):  # Both new assignees emit independent clock events on .81.
            req(bulk, group(writer, me),'PUT',who=editor)
        assert ids(path) == sorted([me, writer])
        assert ids(path + '?page=1&per_page=1') != ids(path + '?page=2&per_page=1')
        assert all(not u.get('email') for u in req(route)['assignees'])
        req(path + '/' + str(me), method='DELETE',who=reader,status=403)
        for _ in range(2):
            with clock(1):  # .81 emits the delete event even when already absent.
                req(path + '/' + str(me), method='DELETE',who=editor,status=204)
        assert ids(path) == [writer]
        req(bulk, group(),'PUT')
        assert not ids(path)
        with clock(2):
            req(bulk, group(writer,me),'PUT')
    previous.append(path)


if __name__ == '__main__':
    rehearse(exercise)
