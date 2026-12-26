"""Concrete old and new scoped API keys; disposable database, no delivery targets."""
from datetime import datetime, timedelta, timezone
import json
import requests
import time
from roundtrip import rehearse, clients


PROJECTS = ['announcement','announcement_update','completion','history','timeline','views_task_order','views_task_order_create']
GRANTS = {'projects':PROJECTS, 'projects_webhooks':['create','delete','read_all','update'],
          'webhooks':['events'], 'migration':['csv_detect','csv_preview','csv_status','csv_migrate']}


def exercise(base, history, write):
    _,owner,reader,editor,stranger = clients(base)
    url = base+'/v2'

    def key(data):
        c = requests.Session()
        c.trust_env=False
        c.headers['Authorization']='Bearer '+data['token']
        return c

    def request(session, path, method='GET', status=200, **args):
        r=session.request(method,url+path,timeout=12,allow_redirects=False,**args)
        assert r.status_code in ((status,) if isinstance(status,int) else status),(method,path,status,r.status_code)
        return r.json() if r.content else None

    def issue(user,grants):
        expiry=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()
        return request(user, '/tokens','POST',201,json={'permissions':grants,'title':'isolated','expires_at':expiry})

    discovered = request(owner,'/routes')
    for group,grants in GRANTS.items():
        assert set(grants) <= discovered[group].keys(),group
    prefix='/projects/9'
    board=prefix+'/views/64/task-order'
    hooks=prefix+'/webhooks'
    notice=prefix+'/announcement'
    for earlier in history:
        client=key(earlier['owner'])
        assert request(client,notice)['title']==earlier['title']
        assert request(client,board+'?bucket_id=46')['order_version']==earlier['order']
        assert any(row['id']==earlier['hook'] and row['events']==['task.updated'] for row in request(client,hooks)['items'])
    if not write:
        print('Rollback sees the new key and its task order, announcement and webhook.', flush=True)
        return

    candidate=bool(history)
    owner_key=issue(owner,GRANTS)
    actor=key(owner_key)
    if candidate:
        # Keep using the token linked to the .81 account after the process switch.
        actor=key(history.pop()['owner'])
        for path in ['/user/settings/webhooks','/tokens','/projects','/system/status','/user/settings/general','/migration/ticktick/status']:
            request(actor,path,status=(401,403))
        for user in [reader,stranger]:
            denied=key(issue(user,GRANTS))
            request(denied,notice,'PUT',403,json={'title':'blocked','revision':0})
            request(denied,hooks,status=403)
            request(denied,prefix+'/completion','POST',403,json={'completed':True})
        single=issue(editor,{'projects':['announcement']})
        restricted=key(single)
        request(restricted,notice)
        request(restricted,notice,'PUT',401,json={'revision':0,'title':'forbidden'})
        request(restricted,board+'?bucket_id=46',status=401)
        request(editor,'/tokens/'+str(single['id']),'DELETE',204)
        request(restricted,notice,status=401)
        print('Cross-resource, project ACL, method and revocation checks passed.',flush=True)
    for endpoint in ['history','timeline']:
        request(actor,'/projects/'+endpoint+'?year=2026')
    current=request(actor,notice)
    title='Candidate bulletin' if candidate else 'Original bulletin'
    change={'revision':current['revision'],'title':title,'content':'<p>Schedule</p>'}
    request(actor,notice,'PUT',json=change)
    assert request(owner,notice)['title']==title
    request(actor,prefix+'/completion','POST',201,json={'completed':True})
    assert request(owner,prefix).get('is_completed')
    request(actor,prefix+'/completion','POST',201,json={'completed':False})
    order=request(actor,board+'?bucket_id=46')
    ids=[t['id'] for t in order['items']]
    body=dict(bucket_id=46,task_ids=[ids[-1]],after_task_id=0,before_task_id=ids[0],order_version=order['order_version'])
    changed=request(actor,board,'POST',json=body)
    assert changed['manual_order_saved'] and changed['verified']
    assert request(owner,board+'?bucket_id=46')['items'][0]['id']==ids[-1]
    print('Project read, revision, completion and ordered column writes passed.',flush=True)
    assert 'task.created' in request(actor,'/webhooks/events')
    create={'events':['task.created'],'target_url':'https://example.invalid/fixture','secret':'test-only'}
    item=request(actor,hooks,'POST',201,json=create)
    assert not item.get('secret')
    request(actor,hooks+'/'+str(item['id']),'PUT',json={'target_url':create['target_url'],'events':['task.updated']})
    if candidate:
        other=request(actor,hooks,'POST',201,json=create)
        request(actor,hooks+'/'+str(other['id']),'DELETE',204)
        assert not any(row['id']==other['id'] for row in request(owner,hooks)['items'])
        payload=b'Title;Project;Done\r\nRecord from file;Lab;no\r\n'
        files={'import':('input.csv',payload)}
        read='/migration/csv/status'
        before=request(actor,read)['id']
        plan=request(actor,'/migration/csv/detect','POST',files=files)
        config={k:plan[k] for k in ('delimiter','quote_char','date_format')}
        config['mapping']=plan['suggested_mapping']
        form={'config':json.dumps(config)}
        preview=request(actor,'/migration/csv/preview','POST',data=form,files=files)
        assert preview['tasks'][0]['title']=='Record from file'
        request(actor,'/migration/csv/migrate','POST',data=form,files=files)
        for _ in range(120):
            result=request(actor,read)
            if result['id']>before and not result['finished_at'].startswith('0001'):
                assert not result['error_kind']
                break
            time.sleep(.15)
        else:
            raise TimeoutError('CSV did not finish')
        assert request(stranger,read)['id']==0
        print('CSV detection, preview, scoped job and isolated status passed.',flush=True)
    history.append(dict(owner=owner_key,hook=item['id'],title=title,order=changed['order_version']))


if __name__=='__main__':
    rehearse(exercise)
