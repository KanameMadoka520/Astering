"""Write and revoke bots, and transfer confirmation of unused Drive data across versions."""
import os
from uuid import uuid4

from restore import drive
from roundtrip import clients, rehearse

BOTS = '/user/bots'
STORE = '/user/storage'
DRIVE = '/drive/files'
PREVIEW = STORE + '/cleanup/preview'
EXECUTE = STORE + '/cleanup/execute'


def exercise(base, history, write):
    req, owner, reader, editor, stranger = clients(base)
    me = req('/user')['id']

    def inventory(fid):
        result = req(STORE + '/files?scope=all&per_page=50')
        return next((row for row in result['items'] if row['id'] == str(fid)), None)

    def plan(fid, action):
        item = inventory(fid)
        assert item and item['kind'] == 'file'
        body = {'items': [dict(kind='file', id=str(fid), revision=item['revision'], action=action)]}
        other = req(PREVIEW, body, who=stranger)['items'][0]
        assert not other['allowed'] and not other.get('name') and not other.get('token')
        first = req(PREVIEW, body)['items'][0]
        assert first['allowed'] and first['token'] and first['action'] == action
        return first['token']

    def apply(fid, action, size):
        proof = plan(fid, action)
        data = dict(confirm=True, tokens=[proof])
        denied = req(EXECUTE, data, who=editor)
        assert denied['failed'] == 1 and not denied['freed_bytes']
        assert inventory(fid) is not None
        result = req(EXECUTE, data)
        assert result['completed'] == 1 and result['freed_bytes'] == size
        replay = req(EXECUTE, data)
        assert replay['freed_bytes'] == 0 and replay['items'][0]['status'] == 'already_done'

    for bot, fid, size in history:
        path = BOTS + '/' + str(bot)
        assert req(path)['name'] == '终稿'
        req(path, method='DELETE', who=reader, status=404)
        req(path, method='DELETE', status=204)
        req(path, status=404)
        assert inventory(fid)['trash']
        apply(fid, 'purge', size)
        assert inventory(fid) is None
        assert owner.get(base+'/v2'+DRIVE+f'/{fid}/download',timeout=5).status_code == 404
    history.clear()
    if not write:
        return
    assert req('/token/test',method='POST')['message']=='ok'
    active = {s['id'] for s in req('/user/sessions')['items']}
    session = owner.post(base+'/v2/login',json={'username':'mapper',
                         'password':os.environ['LAB_LOGIN']},timeout=8)
    session.raise_for_status()
    new = {s['id'] for s in req('/user/sessions')['items']} - active
    assert len(new)==1
    session_path = '/user/sessions/' + new.pop()
    req(session_path,method='DELETE',who=reader,status=403)
    req(session_path,method='DELETE',status=204)
    assert owner.get(base+'/v2/user',headers={'Authorization':'Bearer '+session.json()['token']},timeout=8).status_code==401
    assert {s['id'] for s in req('/user/sessions')['items']} == active
    name = 'bot-' + uuid4().hex[:12]
    body = dict(username=name, status=0, name='自动记录')
    actor = req(BOTS, body, status=201)
    path = BOTS + '/' + str(actor['id'])
    assert actor['bot_owner_id'] == me
    req(path, who=stranger, status=404)
    req(path, body, 'PUT', who=reader, status=404)
    assert req(path, {**body, 'status':2}, 'PUT')['status'] == 2
    update = [{'op':'replace','path':'/name','value':'终稿'}]
    req(path, update, 'PATCH', who=editor, status=404)
    changed = req(path, update, 'PATCH')
    assert changed['name'] == '终稿' and changed['status'] == 2
    assert req(path)['bot_owner_id'] == me
    image = drive['png']()
    uploaded = owner.post(base+'/v2'+DRIVE,files={'file':('fixture.png',image,'image/png')},timeout=10)
    uploaded.raise_for_status()
    fid = uploaded.json()['file_id']
    assert inventory(fid)['size'] == len(image)
    apply(fid,'trash',0)
    assert inventory(fid)['trash']
    history.append((actor['id'],fid,len(image)))


if __name__ == '__main__':
    rehearse(exercise)
