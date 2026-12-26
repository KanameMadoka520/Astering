"""Rehearse file ownership, clean check-in history and reverse copy links."""
from pathlib import Path
import runpy
from roundtrip import clients, rehearse

png = runpy.run_path(str(Path(__file__).resolve().parents[2] /
                        'server/crates/app/src/drive/interop.py'))['png']()

def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
    def inspect(record):
        src, tid, aid, lid, viewer, copy_file, photo, remap = record
        task = f'/tasks/{tid}'
        value = req(task,who=reader)
        assert not value['done'] and value['priority']==4
        assert value['title']=='桅杆检查' and value['hex_color']=='00aa11'
        assert value['related_tasks']['copiedfrom'][0]['id']==src
        assert req(f'/tasks/{src}',who=editor)['related_tasks']['copiedto'][0]['id']==tid
        assert [p['id'] for p in value['assignees']]==[viewer]
        assert [l['id'] for l in value['labels']]==[lid]
        assert len(value['reminders'])==1
        files={f['id']:f['file']['id'] for f in value['attachments']}
        assert len(files)==2 and files[aid]==copy_file
        assert value['cover_image_attachment_id']==photo and photo in files
        assert reader.get(base+f'/v2/tasks/{tid}/attachments/{photo}', timeout=10).content==png
        if remap:
            assert f'/api/v2/tasks/{tid}/attachments/{photo}' in value['description'],value['description']
            assert f'/tasks/{src}/' not in value['description']
        assert req(task+'/comments')['total']==0
        out=req(task+'/routine')
        assert out['enabled'] and not out['completed_today'] and out['revision']==1
        path=task+f'/attachments/{aid}'
        assert reader.get(base+'/v2'+path,timeout=10).content==b'archive record'
        req(path,who=stranger,status=(403,404))
        assert editor.get(base+'/v2/drive/files/'+str(copy_file)+'/download',timeout=10).content==b'archive record'
    for record in previous:inspect(record)
    if not keep:return
    item=req('/projects/9/tasks',dict(title='桅杆检查',priority=4,description='<p>文档</p>',hex_color='00aa11',
        due_date='2028-05-01T04:30:00Z',reminders=[dict(reminder='2028-05-01T04:00:00Z')]),status=201)
    src=item['id']
    path=f'/tasks/{src}'
    req(path+'/comments',dict(comment='a record'),status=201)
    view=req('/user',who=reader)['id']
    req(path+'/assignees',dict(user_id=view),status=201)
    label=req('/labels',dict(title='验收'),status=201)['id']
    req(path+'/labels',dict(label_id=label),status=201)
    resp=owner.post(base+'/v2'+path+'/attachments',files={'files': ('log.txt', b'archive record')}, timeout=15)
    assert resp.status_code==201
    original=resp.json()['success'][0]
    photo=owner.post(base+'/v2'+path+'/attachments',files={'files': ('sheet.png', png, 'image/png')},timeout=10).json()['success'][0]
    photo_id=photo['id']
    description=f'<p>图纸<img src="/api/v1/tasks/{src}/attachments/{photo_id}" alt="图纸"></p>'
    req(path,[dict(op='replace',path='/description',value=description),
              dict(op='replace',path='/cover_image_attachment_id',value=photo_id)],'PATCH')
    cfg=req(path+'/routine',dict(enabled=True, timezone='Asia/Shanghai', revision=0),'PUT')['routine']
    req(path+'/routine/check-in',dict(date=cfg['date'],completed=True,revision=1))
    for who in [reader, stranger]:
        req(path+'/duplicate',method='POST',who=who,status=(403,404))
    copied=req(path+'/duplicate',method='POST',who=editor,status=201)['duplicated_task']
    assert copied['id']!=src and copied['index']!=item['index']
    new,image=sorted(copied['attachments'], key=lambda x:x['file']['name'])
    assert image['file']['id']!=photo['file']['id'] and image['id']!=photo_id
    assert new['id']!=original['id'] and new['file']['id']!=original['file']['id']
    record=(src,copied['id'],new['id'],label,view,new['file']['id'],image['id'],bool(previous))
    inspect(record)
    req(path+'/attachments/'+str(original['id']),method='DELETE',status=204)
    req(path+'/attachments/'+str(photo_id),method='DELETE',status=204)
    inspect(record)
    previous.append(record)

if __name__=='__main__':rehearse(exercise)
