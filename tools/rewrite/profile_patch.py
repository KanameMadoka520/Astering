"""Profile writes use a disposable lab and share only this lab's fixture users."""
from patch_formats import SHORT, OPS
from roundtrip import clients, rehearse

GENERAL='/user/settings/general'
AVATAR='/user/settings/avatar/provider'


def exercise(base, history, write):
    req, owner, reader, editor, stranger=clients(base)
    before=req(GENERAL)
    if history:
        name, provider, note=history[-1]
        assert before['name']==name
        assert before['frontend_settings']['draft']['title']==note
        assert req(AVATAR)['avatar_provider']==provider
    if not write:
        return
    name,provider,note=('队长','initials','沙漠') if history else ('站长','marble','海岸')
    untouched=req(GENERAL,who=reader)
    def change(path, data, status=200):
        short=isinstance(data,str)
        kwargs={'data':data.encode()} if short else {'json':data}
        result=owner.patch(base+'/v2'+path,headers={'Content-Type':SHORT if short else OPS},timeout=10,**kwargs)
        assert result.status_code==status,(path, status,result.status_code)
    change(GENERAL,'{name: '+name+'}')
    assert req(GENERAL)['name']==name
    change(GENERAL,[{'op':'test','path':'/name','value':name},
                    {'op':'add','path':'/frontend_settings','value':{'draft':{'title':'草稿','id':5}}},
                    {'op':'replace','path':'/frontend_settings/draft/title','value':note}])
    result=req(GENERAL)
    assert result['frontend_settings']['draft']=={'title':note,'id':5}
    assert result['language']==before['language']
    change(GENERAL,[{'op':'replace','path':'/name','value':'不应保存'},
                    {'op':'test','path':'/name','value':'过期'}],422)
    assert req(GENERAL)==result
    change(GENERAL,[{'op':'test','path':'/name','value':name}],304)
    assert req(GENERAL,who=reader)==untouched
    change(AVATAR,[{'op':'replace','path':'/avatar_provider','value':provider}])
    assert req(AVATAR)['avatar_provider']==provider
    change(AVATAR,[{'op':'replace','path':'/avatar_provider','value':'invalid'}],412)
    assert req(AVATAR)['avatar_provider']==provider
    history.append((name,provider,note))
    print('Nested edits, failed tests, no-op, invalid provider and user boundaries passed',flush=True)


if __name__ == '__main__':
    rehearse(exercise)
