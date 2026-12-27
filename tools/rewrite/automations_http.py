"""Private encrypted schedules and receipts across both service generations."""
import time
from hashlib import sha256
from uuid import uuid4
from roundtrip import clients, rehearse

BASE='/ai/automations'

def exercise(base, history, write):
    req, owner, reader, editor, stranger=clients(base)
    def inspect(row):
        path=BASE+'/'+row['id']
        for who in [reader,editor,stranger]:
            req(path,who=who,status=404)
            assert not req(BASE,who=who)['items']
            req(path+'/runs',who=who,status=404)
            req(path+'/runs/'+row['run'],who=who,status=404)
        item=req(path)
        assert item['title']==row['title'] and item['revision']==2
        assert item['next_run'] is None and item['last_status']=='succeeded'
        runs=req(path+'/runs')
        assert len(runs['items'])==1 and runs['total']==1
        receipt=req(path+'/runs/'+row['run'])
        assert receipt['status']=='succeeded' and receipt['notification_status']=='sent'
        assert receipt['prompt_sha256']==sha256(row['prompt'].encode()).hexdigest()
        assert 'prompt' not in receipt and 'manual_requests' not in item and 'runs' not in item
        again=req(path+'/run',dict(request_id=row['key']),status=201)
        assert again['id']==receipt['id'] and again['trigger']=='manual'
        assert req(path+'/runs')['total']==1
    for row in history:inspect(row)
    if not write:
        for row in history:req(BASE+'/'+row['id'],dict(expected_revision=2),'DELETE',status=204)
        assert req(BASE)['total']==0
        return
    title='凌晨校验 · '+str(uuid4())[:6]
    spec=dict(title=title,prompt='记录这一天的观察 '+str(uuid4()),kind='reminder',enabled=True,
        timezone='Asia/Shanghai',schedule=dict(kind='weekly',time='05:15',weekdays=[1,4,6]),
        max_runtime_seconds=3600,notify_on_success=True,notify_on_failure=True)
    req(BASE,{**spec,'schedule':dict(kind='weekly',time='05:15',weekdays=[1,1])},status=(400,422))
    req(BASE,{**spec,'timezone':'Wrong/Tz'},status=(400,422))
    disposable=req(BASE,{**spec,'enabled':False,'title':'限本次测试删除'},status=201)
    spare=BASE+'/'+disposable['id']
    req(spare,dict(expected_revision=1),'DELETE',who=stranger,status=404)
    assert req(spare)['revision']==1
    req(spare,dict(expected_revision=1),'DELETE',status=204)
    req(spare,status=404)
    item=req(BASE,spec,status=201)
    path=BASE+'/'+item['id']
    assert item['revision']==1 and item['next_run']
    assert req(BASE+'?q='+title[-6:])['total']==1
    for who in [reader,editor,stranger]:
        req(path,{**spec,'expected_revision':1},'PUT',who,404)
        req(path,dict(expected_revision=1),'DELETE',who,404)
        req(path+'/run',dict(request_id=str(uuid4())),who=who,status=404)
    spec.update(enabled=False,expected_revision=1)
    updated=req(path,spec,'PUT')
    assert updated['revision']==2 and updated['next_run'] is None
    req(path,spec,'PUT',status=409)
    req(path,dict(expected_revision=1),'DELETE',status=409)
    key=str(uuid4())
    run=req(path+'/run',dict(request_id=key),status=201)
    for _ in range(90):
        run=req(path+'/runs/'+run['id'])
        if run['notification_status']=='sent':break
        time.sleep(.1)
    assert run['notification_status']=='sent',run['status']
    row=dict(id=item['id'],prompt=spec['prompt'],key=key,title=title,run=run['id'])
    inspect(row)
    history.append(row)
    print('CAS, wrong actor, run replay and persistent reminder passed',flush=True)

if __name__=='__main__':rehearse(exercise)
