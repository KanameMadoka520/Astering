"""Only callable against a disposable candidate database with lab credentials."""
from http_lab import owner, editor, reader, visitor, call, base, replace

root = call('/projects',dict(title='待撤销的观测',parent_project_id=9))['id']
endpoint = f'/projects/{root}'
preview = endpoint+'/deletion-preview'

def review():
    state=call(preview)
    assert state['etag'].startswith('"') and len(state['etag'])==66
    return state

def attempt(rev,expected):
    out=owner.delete(base+endpoint,timeout=10,headers={'If-Match':rev})
    assert out.status_code==expected,(out.status_code,expected)
    if expected!=204:assert call(endpoint)['id']==root

for user in [editor,reader,visitor]:
    call(preview, auth=user,status=(403,404))
old=review()
child=call('/projects',dict(title='子课题',parent_project_id=root))['id']
attempt(old['etag'],409)
state=review()
assert [item['id'] for item in state['projects']]==[root,child]
tid=call(f'/projects/{child}/tasks',dict(title='计划'))['id']
attempt(state['etag'],409)
state=review()
assert state['projects'][-1]['tasks']==1
call(f'/tasks/{tid}',replace('title','计划变化'),'PATCH')
attempt(state['etag'],409)
current=review()
attempt('*',409)
assert review()==current
attempt(current['etag'],204)
for path in [endpoint,f'/projects/{child}',f'/tasks/{tid}']:
    call(path,status=(403,404))
print('ADMIN review, ACL, subtree, new task, edit, invalid confirmation, successful deletion OK')
