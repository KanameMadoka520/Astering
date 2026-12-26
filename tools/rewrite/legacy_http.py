"""V1 clients on .81, Rust, and .81 again, using the same disposable records."""
from roundtrip import rehearse,clients


def exercise(base,previous,write):
    _,owner,reader,editor,stranger=clients(base)
    def call(path,body=None,verb=None,who=owner,expected=(200,),headers=False):
        method=verb or ('POST' if body is not None else 'GET')
        r=who.request(method,base+'/v1'+path,json=body,timeout=10)
        assert r.status_code in expected,(path,method,expected,r.status_code)
        if headers:
            return r.headers
        if not r.content:
            return None
        obj=r.json()
        if isinstance(obj,dict):
            assert '$schema' not in obj
        if r.status_code>=400:
            assert 'message' in obj and 'status' not in obj
        return obj

    project='/projects/9'
    board=project+'/views/64'
    index=call('/routes')
    assert index['projects']['update']['method']=='POST'
    assert index['projects']['update']['path'].startswith('/api/v1/projects/')
    assert call('/projects?page=0&per_page=3',headers=True)['x-pagination-result-count']=='3'
    assert call(project,headers=True)['x-max-permission']=='2'
    assert call(project,headers=True,who=reader)['x-max-permission']=='0'
    assert len(call(board+'/buckets'))==3
    assert len(call(project+'/projectusers'))>=3
    assert len(call(board+'/tasks?per_page=4'))==3
    for path in ['/labels','/teams','/tokens','/notifications','/projects/9/users','/user/bots','/user/settings/webhooks']:
        assert isinstance(call(path),list),path
    assert call('/migration/csv/status')['id']==0
    print('V1 reads, configuration, roles, pagination and board grouping passed.',flush=True)
    for project_id,task_id,comment_id,label_id in previous:
        target='/projects/'+str(project_id)
        task='/tasks/'+str(task_id)
        assert call(target)['title']=='Polar station'
        assert call(task)['title']=='Observe sun'
        assert call(task+'/comments/'+str(comment_id))['comment']=='Observation saved'
        assert call(task+'/labels')[0]['id']==label_id
        for path in [target,task,task+'/comments',task+'/labels']:
            call(path,who=stranger,expected=(403,404))
    if not write:
        return
    call(project+'/tasks',{'title':'unauthorized'},'PUT',reader,(403,))
    call(project,{'title':'unauthorized'},'POST',stranger,(403,404))
    p=call('/projects',{'title':'Initial'},'PUT',expected=(201,))
    pid=p['id']
    target='/projects/'+str(pid)
    p=call(target)
    p['title']='Polar station'
    call(target,p)
    assert call(target)['title']==p['title']
    assert any(p['id']==pid for p in call('/projects?s=Polar'))
    v=next(v for v in call(target+'/views') if v['view_kind']=='kanban')
    columns=target+'/views/'+str(v['id'])+'/buckets'
    b=call(columns,{'title':'Measurements'},'PUT',expected=(201,))
    b['title']='Measurement records'
    call(columns+'/'+str(b['id']),b)
    assert any(r['title']==b['title'] for r in call(columns))
    t=call(target+'/tasks',{'title':'Observe'},'PUT',expected=(201,))
    task='/tasks/'+str(t['id'])
    changed=call(task)
    changed['title']='Observe sun'
    call(task,changed)
    assert call(task)['title']==changed['title']
    label=call('/labels',{'title':'Solar'},'PUT',expected=(201,))
    call(task+'/labels',{'label_id':label['id']},'PUT',expected=(201,))
    c=call(task+'/comments',{'comment':'Observation saved'},'PUT',expected=(201,))
    assert any(item['id']==c['id'] for item in call(task+'/comments'))
    temporary=call(target+'/tasks',{'title':'Disposable'},'PUT',expected=(201,))
    removed=call('/tasks/'+str(temporary['id']),verb='DELETE')
    assert removed['message']
    previous.append((pid,t['id'],c['id'],label['id']))
    print('V1 write, whole-object updates, column, task, label, comment, removal and ACL passed.',flush=True)


if __name__=='__main__':
    rehearse(exercise)
