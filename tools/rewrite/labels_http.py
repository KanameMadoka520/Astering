"""Label visibility, atomic bulk replace and versioned announcements."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
from http_lab import call,base,owner,reader,editor,visitor,replace

def remove(path,who=owner):
    res=who.delete(base+path,timeout=10,allow_redirects=False)
    assert res.status_code==204,(res.status_code,path)

def conditional(url,who):
    r=who.get(base+url,timeout=10)
    r.raise_for_status()
    cached=who.get(base+url,headers={'If-None-Match':r.headers['ETag']},timeout=10)
    assert cached.status_code==304 and cached.content==b''
    return r.headers['ETag']

origin=next(p['id'] for p in call('/projects?per_page=50')['items'] if p['identifier']=='SEA')
pid=call('/projects',dict(title='公告及共享标签',parent_project_id=origin))['id']
project=f'/projects/{pid}'
notice=project+'/announcement'
assert call(notice,auth=reader)['revision']==0
etag=conditional(notice,reader)
draft=dict(title='  出海计划  ',content='<p>周末启程</p><img src="/private"><script>1</script><a href="https://example.test/">链接</a><table><tr><td rowspan="0">样本</td></tr></table>',revision=0)
call(notice,draft,'PUT',visitor,(403,))
call(notice,draft,'PUT',reader,(403,))
def change(who):
    return call(notice,draft,'PUT',who,(200,409))
with ThreadPoolExecutor(2) as pool:
    ok,conflict=sorted(pool.map(change,[owner,editor]),key=lambda row:'revision' not in row)
assert ok['revision']==1 and conflict['code']==20001
assert ok['title']=='出海计划' and 'nofollow' in ok['content'] and all(x not in ok['content'] for x in ('img','script','rowspan'))
assert reader.get(base+notice,headers={'If-None-Match':etag},timeout=10).status_code==200
stale=[dict(op='test',path='/revision',value=0)]
call(notice,stale+replace('title','强制写'),'PATCH',editor,(409,))
assert call(notice,replace('title','新航次'),'PATCH',editor)['revision']==2
assert call(notice,dict(title='',content='',revision=2),'PUT')['revision']==3
print('Concurrent revision, ACL, stale patch rejection, ETag, sanitization and removal OK')
task=call(project+'/tasks',dict(title='确认人员'))
tags=f"/tasks/{task['id']}/labels"
suffix='tag-'+uuid4().hex[:8]
label=call('/labels',dict(title='测绘-'+suffix,hex_color='#00aacc'))
private=call('/labels',dict(title='个人-'+suffix))
lid,label_id=label['id'],private['id']
url=f'/labels/{lid}'
assert call(url)['max_permission']==2
call(url,auth=reader,status=(403,))
assert call('/labels?q='+suffix,auth=reader)['total']==0
assert call('/labels?q='+str(lid))['items'][0]['hex_color']=='00aacc'
assert call(url,dict(title='检验-'+suffix,hex_color='222222'),'PUT')['hex_color']=='222222'
assert call(url,replace('hex_color','ffa800'),'PATCH')['title']=='检验-'+suffix
call(tags,dict(label_id=lid),auth=editor,status=(403,))
call(tags,dict(label_id=lid))
assert call(tags,dict(label_id=lid),status=(400,))['code']==8001
assert call(url,auth=reader)['max_permission']==0
etag=conditional(url,reader)
call(url,replace('title','无权修改'),'PATCH',editor,(403,))
assert call(tags,auth=reader)['total']==1
assert call('/labels?q='+suffix,auth=editor)['total']==1
assert call('/labels?q='+suffix,auth=visitor)['total']==0
call(tags+'/bulk',dict(labels=[dict(id=label_id)]),'PUT',editor,(403,))
assert call(tags)['items'][0]['id']==lid
both=call(tags+'/bulk',dict(labels=[dict(id=label_id),dict(id=lid),dict(id=lid)]),'PUT')
assert len(both['labels'])==2
remove(tags+'/'+str(lid),editor)
assert reader.get(base+url,headers={'If-None-Match':etag},timeout=10).status_code==403
assert call(tags,auth=reader)['total']==1
remove('/labels/'+str(label_id))
remove(url)
assert call(tags)['total']==0
print('Creator-only PATCH, attachment and bulk replace, inherited scope, revoke before 304, detach and delete OK')
