"""Public links, shared records and creator-only actions in one restored lab DB."""
import requests

from roundtrip import clients, rehearse


def exchange(base, share):
    visitor=requests.Session()
    visitor.trust_env=False
    result=visitor.post(base+'/v2/shares/'+share['hash']+'/auth',timeout=10)
    assert result.status_code==200 and 'Set-Cookie' not in result.headers
    visitor.headers['Authorization']='Bearer '+result.json()['token']
    return visitor


def exercise(base, history, write):
    req, owner, reader, editor, stranger=clients(base)
    for path,uid,ann,task,label in history:
        saved=req(path)
        # .81 no longer resolves a deleted share. Rust retains the virtual
        # author's negative id, which cannot resolve to a human account.
        assert saved['comment']=='回读'
        assert saved['author'] is None or saved['author']['id']==uid
        assert req(ann)['title']=='修订'
        assert {i['id'] for i in req(task+'/labels')['items']}=={label}
    if not write:
        return
    candidate=bool(history)
    project='/projects/'+str(req('/projects',dict(title='公开样本'),status=201)['id'])
    def create(parent):
        return '/tasks/'+str(req(parent+'/tasks',dict(title='样本'),status=201)['id'])
    task,second,other=create(project),create(project),create('/projects/9')
    comments=task+'/comments'
    reactions=task+'/reactions'
    labels=task+'/labels'
    ann=project+'/announcement'
    label=req('/labels',dict(title='可见标签'),status=201)['id']
    hidden=req('/labels',dict(title='私人'),status=201)['id']
    req(other+'/labels',dict(label_id=hidden),status=201)
    for entry in [task,second]:
        req(entry+'/labels',dict(label_id=label),status=201)
    req(reactions,dict(value='✅'),status=201)
    note=req(comments,dict(comment='原稿'),status=201)
    req(ann,dict(title='公开公告',content='样本',revision=0),'PUT')
    def share(level):
        obj=req(project+'/shares',dict(permission=level,name='访问者'),status=201)
        return exchange(base,obj),obj['id']
    view,_=share(0)
    guest,sid=share(1)
    admin,_=share(2)

    for visitor in [view,guest,admin]:
        assert req(comments,who=visitor)['items'][0]['comment']=='原稿'
        assert req(ann,who=visitor)['title']=='公开公告'
        assert req('/labels/'+str(label),who=visitor)['title']=='可见标签'
        assert {i['id'] for i in req(labels,who=visitor)['items']}=={label}
        assert '✅' in req(reactions,who=visitor)
        listed=req('/labels',who=visitor)['items']
        assert [i['id'] for i in listed]==[label]
        for path in (other+'/comments',other+'/reactions',other+'/labels','/labels/'+str(hidden)):
            req(path,who=visitor,status=403)
        req(comments+'/'+str(note['id']),dict(comment='篡改'),'PUT',visitor,403)
        req(reactions,dict(value='⭐'),who=visitor,status=403)
        req(reactions+'/delete',dict(value='✅'),who=visitor,status=403)
        req('/labels',dict(title='新建'),who=visitor,status=403)
    req(labels+'/'+str(label),method='DELETE',who=view,status=403)
    req(labels+'/'+str(label),method='DELETE',who=guest,status=204)
    assert not req(labels,who=view)['items']
    req(labels,dict(label_id=label),who=guest,status=201)
    req(labels+'/bulk',dict(labels=[dict(id=label)]),'PUT',guest)
    change=dict(title='修订',content='样本',revision=1)
    req(ann,change,'PUT',view,403)
    req(ann,change,'PUT',guest)
    assert req(ann,who=view)['title']=='修订'
    if candidate:
        req(labels,dict(label_id=hidden),who=guest,status=403)
        req(labels+'/bulk',dict(labels=[dict(id=hidden)]),'PUT',guest,403)
        assert req(labels,who=view)['items'][0]['id']==label
    req(comments,dict(comment='越权'),who=view,status=403)
    own=req(comments,dict(comment='草稿'),who=guest,status=201)
    assert own['author']['id']==-sid
    path=comments+'/'+str(own['id'])
    req(path,dict(comment='篡改'),'PUT',admin,403)
    req(path,dict(comment='回读'),'PUT',guest)
    req(project+'/shares/'+str(sid),method='DELETE',status=204)
    req(comments,who=guest,status=400 if candidate else 401)
    assert req(path,who=view)['comment']=='回读'
    history.append((path,-sid,ann,task,label))
    for client in (view,guest,admin):
        client.close()


if __name__=='__main__':
    rehearse(exercise)
