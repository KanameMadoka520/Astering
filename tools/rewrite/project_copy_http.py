"""Rehearse project graph copies in a disposable .81 → Rust → .81 database."""
from duplicate_http import png
from roundtrip import clients, rehearse


def exercise(base, history, write):
    req, own, reader, editor, stranger = clients(base)

    def verify(sample):
        dst, src, with_shares, handles, asset = sample
        assert dst != src
        p = '/projects/' + str(dst)
        req(p, who=stranger, status=(403, 404))
        req(p, who=reader, status=200 if with_shares else (403, 404))
        assert req(p)['title'].endswith(' - duplicate')
        assert req(p+'/announcement')['revision'] == 1
        assert req(p+'/announcement')['title'] == '向海'
        all_shares = req(p+'/shares')['items'] or []
        assert len(all_shares) == int(with_shares)
        if all_shares:
            assert all_shares[0]['hash'] != handles
        tasks = req(p+'/tasks')
        assert tasks['total'] == 2
        a, b = [next(t for t in tasks['items'] if t['title'] == key) for key in ['船', '帆']]
        route = '/tasks/' + str(a['id'])
        row = req(route)
        assert row['related_tasks']['subtask'][0]['id'] == b['id']
        assert len(row['labels']) == 1
        # .81 checks assignees before sharing. Rust first grants opt-in shares.
        assert len(row['assignees'] or []) == int(bool(asset) and with_shares)
        assert req(route+'/comments')['total'] == 1
        view = next(v for v in req(p+'/views')['items'] if v['view_kind'] == 'kanban')
        lanes = req(p+'/views/'+str(view['id'])+'/buckets/tasks')['items']
        assert view['done_bucket_id'] in [v['id'] for v in lanes]
        assert view['default_bucket_id'] in [v['id'] for v in lanes]
        assert {t['id'] for lane in lanes for t in lane.get('tasks') or []} == {a['id'], b['id']}
        if asset:
            original, att = asset
            replica = row['attachments'][0]
            key = replica['id']
            assert key != att and replica['file']['id'] != original
            assert row['cover_image_attachment_id'] == key
            local = route + '/attachments/' + str(key)
            assert local in row['description']
            assert local in req(route+'/comments')['items'][0]['comment']
            assert own.get(base+'/v2'+local, timeout=8).content == png
            assert own.get(base+'/v2'+p+'/background', timeout=8).content == png
        print('project copy verified', 'with grants' if with_shares else 'private',
              'media' if asset else 'graph', flush=True)

    for sample in history:
        verify(sample)
    if not write:
        return
    rust = bool(history)
    src = req('/projects', {'title':'飞行档案'}, status=201)['id']
    p = '/projects/' + str(src)
    req(p+'/users', {'username':'reader','permission':0}, status=201)
    handle = req(p+'/shares',{'permission':0,'name':'观测站'}, status=201)['hash']
    req(p+'/announcement', {'title':'向海','revision':0,'content':'<p>公开定稿</p>'}, 'PUT')
    a, b = [req(p+'/tasks', {'title':key}, status=201)['id'] for key in ['船','帆']]
    route = '/tasks/' + str(a)
    req(route+'/relations', {'other_task_id':b,'relation_kind':'subtask'}, status=201)
    req(route+'/assignees', {'user_id':req('/user',who=reader)['id']},status=201)
    lid = req('/labels',{'title':'海岸线'}, status=201)['id']
    req(route+'/labels',{'label_id':lid},status=201)
    comment = '方案'
    asset = None
    if rust:
        if not own.put(base+'/v2'+p+'/backgrounds/upload', files={'background':('sheet.png', png,'image/png')},
                       headers={'X-Vikunja-Image-Mode':'original'},timeout=10).ok:
            raise AssertionError('Background could not be uploaded')
        photo = own.post(base+'/v2'+route+'/attachments', files={'files':('sheet.png', png, 'image/png')},timeout=10).json()['success'][0]
        asset = (photo['file']['id'],photo['id'])
        link = route+'/attachments/'+str(photo['id'])
        comment = '<p>图纸<img src="/api/v1'+link+'" alt="图纸"></p>'
        req(route,[dict(op='replace',path='/description',value=comment),
                   dict(op='replace',path='/cover_image_attachment_id',value=photo['id'])], 'PATCH')
        req(p+'/duplicate', {'parent_project_id':src}, who=reader,status=403)
        stale = own.post(base+'/v2'+p+'/duplicate',json={},headers={'X-Astering-Project-Updated':'stale'},timeout=10)
        assert stale.status_code == 409
    req(route+'/comments',{'comment':comment},status=201)
    req(p+'/duplicate', {}, who=stranger,status=(403,404))
    for shared in (False, True):
        sample = req(p+'/duplicate', {'duplicate_shares':shared}, status=201)['duplicated_project']
        record = sample['id'],src,shared,handle,asset
        verify(record)
        history.append(record)
    if rust:
        req(link,method='DELETE',status=204)
        req(p+'/background',method='DELETE',status=(200,204))
        verify(history[-1])


if __name__ == '__main__':
    rehearse(exercise)
