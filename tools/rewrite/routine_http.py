"""Round-trip .81 local days, amount history, calendar identity and ACLs."""
from roundtrip import clients, rehearse


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)

    def history(c, day):
        y, m, _ = day.split('-')
        return req(c + '/history?year=' + y + '&month=' + m, who=reader)

    for c, expected, before, day in previous:
        now = req(c, who=reader)
        for key in ['period','timezone','date','current_amount','completed_by_id','target',
                    'completed_period','completed_today','unit','schedule_key','revision']:
            assert now[key] == expected[key], (key, now[key], expected[key])
        assert history(c, now['date'])['total_checkins'] == 2
        h = history(c, day)
        assert before == h['items'][0]['completed_by_id'] and len(h['items']) == 1
        assert h['longest_streak'] == h['current_streak'] == 1
    if not keep:
        return
    task = req('/projects/9/tasks', dict(title='每周读书'), status=201)
    path = '/tasks/' + str(task['id'])
    c = path + '/routine'
    actor = req('/user',who=editor)['id']
    cfg = dict(enabled=True, timezone='Asia/Shanghai', revision=0)
    assert req(c)['enabled'] is False
    req(c, who=stranger, status=(403,404))
    req(c,cfg,'PUT',reader,403)
    daily = req(c,cfg,'PUT')['routine']
    assert daily['schedule_key'] == '52ee5521e462aaaeb3744563e7847f1b1e70a3e98f835ac743941e5a71d71fb7'
    assert req(c,cfg,'PUT',status=409)['code']==20002
    day = daily['date']
    check = c+'/check-in'
    a = req(check,dict(date=day,completed=True),who=editor)
    b = req(check,dict(date=day,completed=True))
    assert not a['done'] and a['routine']['completed_by_id']==actor
    assert a['routine']['completed_at']==b['routine']['completed_at']
    assert history(c,day)['total_checkins']==1
    cfg.update(revision=1,period='weekly',week_start=1,target=3,unit='节',reset_hour=4,reset_minute=30)
    weekly = req(c,cfg,'PUT')['routine']
    date = weekly['date']
    assert not weekly['completed_period'] and weekly['revision']==2
    req(check,dict(date=date,completed=True),status=409)
    progress=c+'/progress'
    body=dict(date=date,revision=2,amount=1)
    req(progress,body,who=reader,status=403)
    req(progress,dict(body,date='1970-01-01'),status=409)
    req(progress,dict(body,revision=1),status=409)
    reduced = req(progress,body)
    assert reduced['routine']['current_amount']==1
    assert not reduced['routine']['completed_period']
    assert history(c,date)['periods'][0]['completed_at'] is None
    achieved = req(progress,dict(body,amount=4),who=editor)
    assert achieved['routine']['completed_period']
    higher = req(progress,dict(body,amount=6))
    assert higher['routine']['completed_by_id']==actor
    assert higher['routine']['completed_at']==achieved['routine']['completed_at']
    done=req(check,dict(date=date,revision=2,completed=True))
    assert done['routine']['current_amount']==6
    undone=req(check,dict(date=date,revision=2,completed=False))
    assert undone['routine']['current_amount']==0 and not undone['done']
    assert history(c,date)['total_checkins']==1
    req(c,[dict(op='replace',path='/paused',value=True)],'PATCH')
    req(progress,dict(body,revision=3),status=400)
    cfg.update(revision=3)
    current=req(c,cfg,'PUT')['routine']
    assert current['revision']==4 and not current['paused']
    final = req(progress,dict(body,amount=3,revision=4))['routine']
    assert history(c,date)['total_checkins']==2
    assert req(path,who=reader)['routine']['schedule_key']==weekly['schedule_key']
    previous.append((c,final,actor,day))


if __name__ == '__main__':
    rehearse(exercise)
