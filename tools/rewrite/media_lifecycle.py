"""One physical original crossing five features, permissions and two releases."""
import os
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory

from archive_http import cli
from restore import database, dump, restore, drive, new, old, verify_lab
from roundtrip import clients
from traffic_http import sql

NAME = 'field-observation.png'
PNG = drive['png']()


def update(session, base, path, body, status=200):
    # Drive and Compass partial updates use application/json. Only the task
    # description edit below uses an RFC 6902 operation list.
    response = session.patch(base+'/v2'+path, json=body, timeout=10)
    assert response.status_code == status, (path, status, response.status_code, response.text[:200])
    return response.json()


def stage(base):
    req, owner, reader, editor, stranger = clients(base)
    user = req('/user', who=editor)
    project = req('/projects', {'title': '私有测绘'}, status=201)['id']
    parent = '/projects/' + str(project)
    for who, permission in [(reader, 0), (editor, 1)]:
        req(parent+'/users', {'username': req('/user', who=who)['username'],
                              'permission': permission}, status=201)
    team = req('/teams', {'name': '私人研究小组'}, status=201)['id']
    req(f'/teams/{team}/members', {'username': user['username']}, status=201)
    space = req('/compass/spaces', {'team_id': team, 'theme': 'ink', 'title': '观测日志'}, status=201)['id']
    portal = f'/compass/spaces/{space}'
    task = req(parent+'/tasks', {'title': '摄影机检查'}, status=201)['id']
    record = f'/tasks/{task}'
    r = editor.post(base+'/v2/drive/files', files={'file': (NAME, PNG, 'image/png')}, timeout=10)
    r.raise_for_status()
    fid = r.json()['file_id']
    path = '/drive/files/' + str(fid)

    def revision():
        return req('/drive/files?file_id='+str(fid), who=editor)['files'][0]['revision']

    aid = req(path+'/attach', {'task_id': task, 'revision': revision()}, who=editor)['id']
    img = f'{record}/attachments/{aid}'
    field = f'<p>共享照片</p><img src="/api/v2{img}">'
    req(record, [{'op': 'replace', 'path': '/description', 'value': field},
                 {'op': 'replace', 'path': '/cover_image_attachment_id', 'value': aid}], 'PATCH')
    req(record+'/comments', {'comment': field}, status=201)
    req(path+'/cover', {'project_id': project, 'revision': revision()}, who=editor)
    entry = req(portal+'/entries', {'title': '采集说明', 'theme': 'inherit', 'kind': 'principle',
                'state': 'active', 'content': f'<img data-compass-image="{fid}">'}, who=editor, status=201)
    assert entry['image_count'] == 1
    update(owner, base, portal, {'revision': 1, 'background_file_id': fid})
    version = req(parent+'/versions', {'name': '校准前', 'request_id': secrets.token_hex(16)})
    assert version['file_count'] == 1 and version['referenced_file_bytes'] == len(PNG)
    return dict(user=user['id'], username=user['username'], project=project, team=team,
                first_owner=req('/user')['id'], next_owner=req('/user', who=reader)['id'],
                space=space, fid=fid, task=task, aid=aid, version=version['id'])


def check(base, db, files, state, *, legacy, revoke=False, revoked=False, changed=False):
    req, owner, reader, editor, stranger = clients(base)
    fid, task, aid = state['fid'], state['task'], state['aid']
    parent = '/projects/' + str(state['project'])
    portal = '/compass/spaces/' + str(state['space'])
    path = f'/drive/files/{fid}'
    record = f'/tasks/{task}'
    img = record+f'/attachments/{aid}'
    link = [img, parent+'/background', parent+'/versions/'+str(state['version'])+f'/files/{fid}']
    chart = portal+f'/images/{fid}'

    def file(who, url, access=True, **headers):
        r = who.get(base+'/v2'+url, timeout=10, headers=headers)
        if access:
            assert r.status_code == 200 and r.content == PNG, (url, r.status_code, len(r.content))
            return r.headers.get('ETag')
        assert r.status_code in (403, 404) and r.content != PNG, (url, r.status_code)

    def stats():
        assert (files/str(fid)).read_bytes() == PNG
        assert sql(db, 'SELECT count(*) FROM files') == '1'
        assert int(sql(db, f'SELECT owner_id FROM drive_files WHERE file_id={fid}')) == state['user']
        for who, count in [(owner, 0), (editor, 1), (reader, 0), (stranger, 0)]:
            data = req('/user/storage', who=who)
            assert data['original_file_bytes'] == count * len(PNG) and data['drive_file_count'] == count, (
                who is editor, data['original_file_bytes'], data['drive_file_count'])
            assert req('/drive/files', who=who)['bytes'] == count * len(PNG)

    def patch(action, confirm=True, status=200):
        rev = req('/drive/files?trash='+str(action!='trash').lower()+f'&file_id={fid}',
                  who=editor)['files'][0]['revision']
        return update(editor, base, path, {'revision': rev, 'action': action, 'confirm': confirm,
                                           'confirm_name': NAME}, status)

    def protect_recycle():
        if legacy:
            assert patch('trash', False, 409)['detail'] == 'drive_confirm'
            patch('trash')
        else:
            assert patch('trash', False, 409)['detail'] == 'drive_in_use'
            assert patch('trash', status=409)['detail'] == 'drive_in_use'
            assert req(f'/drive/files?orphan=true&file_id={fid}', who=editor)['total'] == 0
            # Rehearse a tombstone accepted before the new trash guard.
            sql(db, f'UPDATE drive_files SET trashed_at=now(), revision=revision+1 WHERE file_id={fid}')
        assert patch('purge', status=409)['detail'] == 'drive_in_use'

    def legal():
        assert req(record, who=reader)['cover_image_attachment_id'] == aid
        assert img in req(record, who=reader)['description']
        assert img in req(record+'/comments', who=reader)['items'][0]['comment']
        for resource in link:
            file(owner, resource, not changed)
            file(reader, resource)
            file(stranger, resource, False)
        file(owner, chart)
        file(reader, chart, False)
        file(owner, path+'/download', False)
        file(editor, path+'/download')
        req(path+'/usages', who=reader, status=404)
        stats()

    legal()
    uses = req(path+'/usages', who=editor)
    expected = {'project_history', 'project_cover', 'compass_entry', 'compass_background'}
    if not revoked:
        assert {u['kind'] for u in uses} == expected | {'task_cover'}, uses
        assert not any(u.get('restricted') for u in uses)
    if revoke:
        tags = {url: file(editor, url) for url in link+[chart]}
        protect_recycle()
        for url in tags:
            file(editor, url)
        patch('restore')
        legal()
        req(parent+'/users/'+state['username'], method='DELETE', status=204)
        req('/teams/'+str(state['team'])+'/members/'+state['username'], method='DELETE', status=204)
        for url, tag in tags.items():
            file(editor, url, False, **({'If-None-Match': tag} if tag else {}))
        legal()
        print('PASS trash and purge guards, legacy restore and team revocation with warm validators', flush=True)
    if revoke or revoked:
        uses = req(path+'/usages', who=editor)
        assert len(uses) == 5 and all(u.get('restricted') and not u.get('title') and not u.get('url')
                                      for u in uses), uses
        for url in link+[chart]:
            file(editor, url, False)
        protect_recycle()
        patch('restore')
        stats()
    print('PASS one original, five usage kinds, four accounts, media isolation', flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    for before, after in [(old, new), (new, old)]:
        with TemporaryDirectory() as work, database('a') as db:
            files=Path(work)/'files'
            files.mkdir()
            archive=Path(work)/'seed'
            restore(db, archive, dump('reference', archive))
            cli(db, files, "migrate", "up")
            print(before.__name__, 'to', after.__name__, flush=True)
            with before(db, files) as base:
                state = stage(base)
                check(base, db, files, state, legacy=before is old)
            with after(db, files) as base:
                check(base, db, files, state, legacy=after is old, revoke=True)
            # Seed a second ownership state only while both applications are
            # offline. This tests authorization after a handover, not the
            # separate licence-gated administrative transfer endpoint.
            pid = state['project']
            assert int(sql(db, f'''UPDATE projects SET owner_id={state["next_owner"]}
                                 WHERE id={pid} AND owner_id={state["first_owner"]}
                                 RETURNING owner_id''').splitlines()[0]) == state['next_owner']
            for app in before, after:
                with app(db, files) as base:
                    check(base, db, files, state, legacy=app is old, revoked=True, changed=True)
            print('PASS handover fixture, old owner lost project access but retained the team space', flush=True)


if __name__ == '__main__':
    main()
