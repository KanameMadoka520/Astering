"""Cross-version API scopes under a real bot's identity in a disposable .81 lab."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import requests

from roundtrip import clients, rehearse

SCOPES = {
    'tasks_comments': ['read_all','read_one','create','update','delete'],
    'tasks_labels': ['read_all','create','delete','update_bulk'],
    'labels': ['read_all','read_one','create','update','delete'],
    'projects': ['announcement','announcement_update'],
    'reactions': ['read_all','create','delete'],
}


def exercise(base, history, write):
    req, owner, reader, editor, stranger = clients(base)
    for project, task, comment, label, name, key in history:
        with requests.Session() as robot:
            robot.trust_env=False
            robot.headers['Authorization']='Bearer '+key
            req(task+'/labels',who=robot,status=401)
            req(project+'/announcement',who=robot,status=401)
        assert req(task+'/comments/'+str(comment),who=reader)['author']['username']==name
        assert req('/labels/'+str(label),who=reader)['title']==name
        assert req(project+'/announcement',who=reader)['title']==name
    if not write:
        return
    name='bot-'+uuid4().hex[:12]
    robot=req('/user/bots',dict(username=name,name='观测助理',status=0),status=201)
    expiry=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()
    key=req('/tokens',dict(title='isolated',owner_id=robot['id'],permissions=SCOPES,expires_at=expiry),status=201)
    sibling_name='bot-'+uuid4().hex[:12]
    sibling=req('/user/bots',dict(username=sibling_name,name='旁站记录',status=0),status=201)
    other=owner.post(base+'/v2/tokens',json=dict(title='observer',owner_id=sibling['id'],permissions=SCOPES,expires_at=expiry),timeout=10)
    assert other.status_code==201
    same=requests.Session()
    same.trust_env=False
    same.headers['Authorization']='Bearer '+other.json()['token']
    own=req('/labels',dict(title='private-'+name),status=201)['id']
    foreign=req('/labels',dict(title='foreign-'+name),who=stranger,status=201)['id']
    who=requests.Session()
    who.trust_env=False
    who.headers['Authorization']='Bearer '+key['token']

    def bot(path, body=None, verb=None, status=200):
        return req(path,body,verb,who,status)

    project='/projects/'+str(req('/projects',dict(title='独立观测站',parent_project_id=9),status=201)['id'])
    users=project+'/users'
    task='/tasks/'+str(req(project+'/tasks',dict(title='校对潮位记录'),status=201)['id'])
    discussion=task+'/comments'
    reactions=task+'/reactions'
    labels=task+'/labels'
    notice=project+'/announcement'
    for path in (labels,notice,reactions,discussion):
        bot(path,status=403)
    bot('/user/settings/webhooks',status=401)
    req(users,dict(username=name,permission=0),status=201)
    assert bot(labels)['total']==0
    assert bot(notice)['revision']==0
    assert not bot(reactions)
    bot(reactions,dict(value='⭐'),status=403)
    bot(discussion,dict(comment='仅查看'),status=403)
    bot(notice,dict(title='草稿',content='测试',revision=0),'PUT',403)
    req(users+'/'+name,dict(permission=1),'PUT')
    assert bot(notice,dict(title=name,content='<p>第一次</p>',revision=0),'PUT')['revision']==1

    comment=bot(discussion,dict(comment='出发'),status=201)
    row=discussion+'/'+str(comment['id'])
    assert bot(row)['author']['username']==name
    bot(row,dict(comment='完成校对'),'PUT')
    req(row,dict(comment='不应替代作者'),'PUT',owner,403)
    assert req(row,who=editor)['comment']=='完成校对'
    for path in (reactions,'/comments/'+str(comment['id'])+'/reactions'):
        bot(path,dict(value='⭐'),status=201)
        req(path+'/delete',dict(value='⭐'))
        assert [user['username'] for user in bot(path)['⭐']]==[name]
        bot(path+'/delete',dict(value='⭐'))
        assert not req(path)
    label=bot('/labels',dict(title=name),status=201)['id']
    single='/labels/'+str(label)
    assert req(single)['max_permission']==2
    req(single,who=editor,status=403)
    assert bot('/labels/'+str(own))['max_permission']==0
    assert req(single,who=same)['max_permission']==0
    assert {v['id'] for v in req('/labels?q='+name,who=same)['items']}=={label,own}
    assert {v['id'] for v in bot('/labels?q='+name)['items']}=={label,own}
    bot('/labels/'+str(foreign),status=403)
    bot('/labels/'+str(own),dict(title='禁止'),'PUT',403)
    req(single,dict(title='禁止'),'PUT',same,403)
    req(single,method='DELETE',who=same,status=403)
    req(single,dict(title=name),'PUT',owner)
    bot(labels,dict(label_id=own),status=201)
    bot(labels+'/'+str(own),verb='DELETE',status=204)
    bot(labels,dict(label_id=label),status=201)
    assert req(single,who=reader)['max_permission']==0
    req(single,dict(title='覆盖'),'PUT',editor,403)
    bot(labels+'/'+str(label),verb='DELETE',status=204)
    req(single,who=reader,status=403)
    bot(labels+'/bulk',dict(labels=[dict(id=label)]),'PUT')
    assert req(labels)['items'][0]['id']==label
    req(users+'/'+name,method='DELETE',status=204)
    for path in (row,notice,reactions,labels):
        bot(path,status=403)
    req('/tokens/'+str(key['id']),method='DELETE',status=204)
    bot(single,status=401)
    req('/tokens/'+str(other.json()['id']),method='DELETE',status=204)
    same.close()
    who.close()
    history.append((project,task,comment['id'],label,name,key['token']))
    print('Bot grants, authorship, project revocation and key retirement passed',flush=True)


if __name__ == '__main__':
    rehearse(exercise)
