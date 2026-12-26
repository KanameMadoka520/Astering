"""Task covers, favorites and zero progress across principals."""
from pathlib import Path
import runpy

from http_lab import base, owner, reader, editor, visitor, call, replace

png = runpy.run_path(str(Path(__file__).resolve().parents[2] /
                        'server/crates/app/src/drive/interop.py'))['png']()
sea = next(p['id'] for p in call('/projects?per_page=50')['items'] if p['identifier']=='SEA')
pid = call('/projects',dict(title='封面与附件',parent_project_id=sea))['id']
url = f'/projects/{pid}/tasks'
a,b = ['/tasks/'+str(call(url,dict(title=name))['id']) for name in ('航线','校样')]
files = [('files', ('map.png', png)), ('files', ('paper.png', b'no raster'))]
r = owner.post(base+a+'/attachments', files=files, timeout=15)
assert r.status_code==201
photo,plain = [item['id'] for item in r.json()['success']]
def cover(id):
    return replace('cover_image_attachment_id',id)
call(a,cover(photo),'PATCH',reader,(403,))
call(a,cover(photo),'PATCH',visitor,(403,))
call(b,cover(photo),'PATCH',editor,(404,))
call(a,cover(plain),'PATCH',editor,(422,))
assert call(a,cover(photo),'PATCH',editor)['cover_image_attachment_id']==photo
assert call(a,auth=reader)['cover_image_attachment_id']==photo
test=[dict(op='test',path='/percent_done',value=0)]
assert call(a,test+replace('percent_done',0.8),'PATCH')['percent_done']==0.8
call(a,test+replace('percent_done',0.3),'PATCH',editor,(409,))
assert call(a,replace('percent_done',0),'PATCH')['percent_done']==0
assert call(a,replace('is_favorite',True),'PATCH')['is_favorite']
assert not call(a,auth=editor)['is_favorite']
old=call(a)['updated']
assert not call(a,replace('is_favorite',False),'PATCH')['is_favorite']
assert old==call(a)['updated']
assert not call(a,cover(0),'PATCH')['cover_image_attachment_id']
assert len(call(a)['attachments'])==2
call(a,cover(photo),'PATCH')
assert editor.delete(base+a+'/attachments/'+str(photo),timeout=10).status_code==204
assert not call(a)['cover_image_attachment_id']
call(a,cover(photo),'PATCH',editor,(404,))
print('Cover bound to original task, byte check, ACL, progress test, favorites isolation, removal OK')
