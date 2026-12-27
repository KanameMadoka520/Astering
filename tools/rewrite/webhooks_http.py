"""Synthetic subscriptions. No requests to the targets. Only disposable .81 databases."""
from roundtrip import rehearse, clients
import json

personal = '/user/settings/webhooks'
project = '/projects/9/webhooks'


def hidden(data):
    assert all(data.get(k) == '' for k in ('secret','basic_auth_user','basic_auth_password'))
    assert 'synthetic-only' not in json.dumps(data)


def exercise(base, previous, write):
    req, owner, reader, editor, stranger = clients(base)
    public = req('/webhooks/events')
    private = req(personal + '/events')
    assert len(public) == 19 and sorted(public) == public
    assert private == ['task.overdue','task.reminder.fired','tasks.overdue']
    if previous:
        assert previous[0] == (public, private)
    else:
        previous.append((public, private))
    req(project, who=reader, status=403)
    req(project, who=stranger, status=403)
    for endpoint, event, second in [(personal, 'task.overdue','task.reminder.fired'),
                                    (project, 'task.created','task.updated')]:
        mine = endpoint == personal
        data = {'target_url': 'https://example.invalid/synthetic','events': [event],
                'secret':'synthetic-only','basic_auth_user':'synthetic-only',
                'basic_auth_password':'synthetic-only'}
        records = req(endpoint)
        assert not req(personal, who=editor)['items']
        if not mine:
            assert req(endpoint,who=editor)['items'] == records['items']
        for item in records['items']:
            hidden(item)
            assert item['target_url']==data['target_url'] and item['events']==[second]
            assert item['user_id']==(4 if mine else 0) and item['project_id']==(0 if mine else 9)
        if not write:
            assert len(records['items']) == 2
            continue
        rust = len(previous)>1
        if rust:
            assert len(records['items'])==1
            url=endpoint+'/'+str(records['items'][0]['id'])
            req(url,dict(data,events=[second]),'PUT',who=editor if mine else reader,status=403)
            req(url,method='DELETE',who=stranger,status=403)
            req(endpoint,dict(data,events=['task.created' if mine else 'x']),status=422)
            req(endpoint,dict(data,target_url='https://name:password@example.invalid/'),status=422)
            req(endpoint,dict(data,events=[]),status=422)
            if mine:
                req(url,dict(data,events=['task.created']),'PUT',status=422)
            req(url,{'events':[event]},'PUT',status=422)
            req(url,dict(data,target_url='bad URL'),'PUT',status=422)
            unchanged=req(endpoint)['items'][0]
            assert unchanged['events']==[second] and unchanged['target_url']==data['target_url']
            req(url,dict(data,events=[second]),'PUT')
        record=req(endpoint, data,status=201)
        hidden(record)
        saved = endpoint + '/' + str(record['id'])
        update=dict(target_url='https://example.invalid/ignore',events=[second])
        req(saved, update, 'PUT')
        result=req(endpoint+'?page=2&per_page=1' if rust else endpoint)
        assert result['items'][-1]['events']==[second]
        assert result['items'][-1]['target_url']==data['target_url']
        hidden(result['items'][-1])
        if rust:
            assert result['total']==2 and result['total_pages']==2
            bad=(project if mine else personal)+'/'+str(record['id'])
            req(bad,dict(data,events=['task.created' if mine else 'task.overdue']),'PUT',status=403)
            req(bad,method='DELETE',status=403)
            tmp=req(endpoint,dict(data,user_id=999,project_id=8,id=1),status=201)
            assert tmp['project_id']==(0 if mine else 9)
            assert tmp['user_id']==(4 if mine else 0)
            req(endpoint+'/'+str(tmp['id']),method='DELETE',status=204)
            assert req(endpoint)['total']==2
    previous.append(write)


if __name__ == '__main__':
    rehearse(exercise)
