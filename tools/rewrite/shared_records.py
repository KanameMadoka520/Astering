"""Cross-version checks of shared records. Only disposable .81 databases.

A reader can see attached labels and comments. A collaborator can detach a
label but may not rename it or edit someone else's comment or reaction.
Check author, parent, ACL and persisted state, including after a downgrade.
"""
from uuid import uuid4

from roundtrip import clients, rehearse


def replace(field, value):
    return [dict(op='replace', path='/'+field, value=value)]


def ids(page):
    return {entry['id'] for entry in page['items']}


def exercise(base, previous, write):
    req, _, reader, editor, stranger = clients(base)
    for project, task, public, deleted, text, comment, events in previous:
        labels = task + '/labels'
        assert ids(req(labels, who=reader)) == {public}
        assert req('/labels/'+str(public), who=reader)['title'] == text
        assert deleted not in ids(req('/labels?q='+text))
        assert req(project+'/announcement', who=reader)['title'] == text
        assert req(task+'/comments/'+str(comment), who=reader)['comment'] == text
        for path in [task, '/comments/'+str(comment)]:
            authors = req(path+'/reactions', who=reader)['⭐']
            assert [author['username'] for author in authors] == ['editor']
        assert set(req('/webhooks/events')) == events
    if not write:
        return
    # Numeric q values are label IDs in both engines. A random hex code
    # can be all digits, silently switching the search mode.
    suffix = 'tag-' + uuid4().hex[:12]
    name = '航线校对-'+suffix
    pid = req('/projects', dict(title='航标',parent_project_id=9), status=201)['id']
    project = '/projects/'+str(pid)
    task = '/tasks/'+str(req(project+'/tasks', dict(title='校正北向'),status=201)['id'])
    other = '/tasks/'+str(req(project+'/tasks', dict(title='校正地磁'),status=201)['id'])
    notice = project+'/announcement'
    draft = dict(title='一期',content='<p>海风</p>',revision=0)
    req(notice, who=stranger, status=403)
    req(notice, draft,'PUT',reader,403)
    assert req(notice, draft,'PUT',editor)['revision']==1
    req(notice, replace('title','不应生效'),'PATCH',reader,403)
    updated=req(notice,replace('title',name),'PATCH')
    assert (updated['revision'],updated['title']) == (2,name)
    assert req(notice,who=reader)['title']==name
    req(notice,draft,'PUT',editor,409)
    print('Announcement revision, PATCH, rollback, inherited rights',flush=True)

    def label(title):
        return req('/labels',dict(title=title,hex_color='132b52'),status=201)['id']
    numeric='235025332626'
    number=label(numeric)
    assert not ids(req('/labels?q='+numeric))
    assert ids(req('/labels?q='+str(number)))=={number}
    req('/labels/'+str(number),None,'DELETE',status=204)
    public, deleted=label(suffix),label(name+'-待删除')
    row='/labels/'+str(public)
    labelset=task+'/labels'
    req(row,who=reader,status=403)
    req(row,dict(title='远航',hex_color='121212'),'PUT')
    assert req(row)['title']=='远航'
    req(row,replace('title',name),'PATCH')
    assert req(row)['title']==name
    req(labelset,dict(label_id=public),status=201)
    req(labelset,dict(label_id=public),status=400)
    assert req(row,who=editor)['max_permission']==0
    assert ids(req('/labels?q='+suffix,who=editor))=={public}
    assert ids(req('/labels?q='+suffix,who=stranger))==set()
    req(row,dict(title='编辑者'),'PUT',editor,403)
    req(row,replace('title','成员'),'PATCH',editor,403)
    req(row,None,'DELETE',editor,403)
    req(labelset,who=stranger,status=403)
    req(labelset+'/'+str(public),None,'DELETE',reader,403)
    req(labelset+'/'+str(public),None,'DELETE',editor,204)
    assert not ids(req(labelset,who=reader))
    req(row,who=reader,status=403)
    req(labelset,dict(label_id=public),who=reader,status=403)
    bulk=labelset+'/bulk'
    both={'labels':[{'id':public},{'id':deleted}]}
    req(bulk,both,'PUT',reader,403)
    req(bulk,both,'PUT')
    assert ids(req(labelset,who=reader))=={public,deleted}
    req('/labels/'+str(deleted),None,'DELETE',status=204)
    assert ids(req(labelset,who=reader))=={public}
    print('Creator-only changes, inherited labels, detach, replace and delete',flush=True)

    comments=task+'/comments'
    comment=req(comments,dict(comment='脚注'),status=201)['id']
    item=comments+'/'+str(comment)
    req(item,replace('comment','越权'),'PATCH',editor,403)
    req(item,dict(comment='记录'),'PUT')
    req(item,replace('comment',name),'PATCH')
    assert req(item,who=reader)['comment']==name
    assert comment in ids(req(comments,who=editor))
    req(other+'/comments/'+str(comment),who=reader,status=(403,404))
    req(item,None,'DELETE',reader,403)
    for path in [task, '/comments/'+str(comment)]:
        path+='/reactions'
        emoji=dict(value='⭐')
        req(path,emoji,status=201)
        req(path,emoji,who=editor,status=201)
        req(path+'/delete',emoji,who=reader,status=403)
        req(path+'/delete',emoji,who=stranger,status=(403,404))
        assert sorted(u['username'] for u in req(path,who=reader)['⭐'])==['editor','mapper']
        req(path+'/delete',emoji)
        assert [u['username'] for u in req(path,who=reader)['⭐']]==['editor']
    print('Comment containment, distinct authors and deletion scope',flush=True)
    for endpoint,event in [(project+'/webhooks','task.updated'),('/user/settings/webhooks','task.overdue')]:
        data=dict(target_url='https://sink.invalid/events',events=[event],secret='synthetic-only')
        if endpoint.startswith('/projects'):
            req(endpoint,data,who=reader,status=403)
        record=req(endpoint,data,status=201)
        uid=record['id']
        assert uid in ids(req(endpoint))
        url=endpoint+'/'+str(uid)
        change = 'task.reminder.fired' if event=='task.overdue' else 'task.created'
        for update in [{'events':[change]}, {'target_url':'not a URL','events':[change]}]:
            req(url,update,'PUT',status=422)
        state=next(v for v in req(endpoint)['items'] if v['id']==uid)
        assert state['events']==[event] and state['target_url']==data['target_url']
        req(url,data,'PUT',stranger,403)
        req(url,None,'DELETE',stranger,403)
        assert uid in ids(req(endpoint))
        req(url,None,'DELETE',status=204)
        assert uid not in ids(req(endpoint))
    previous.append((project,task,public,deleted,name,comment,set(req('/webhooks/events'))))
    print('Project and account subscriptions, isolation and real delete',flush=True)


if __name__ == '__main__':
    rehearse(exercise)
