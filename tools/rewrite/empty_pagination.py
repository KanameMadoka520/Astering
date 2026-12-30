"""Public v2 list queries. Empty optional page fields default without relaxing zero/duplicates."""
from roundtrip import clients,rehearse


def run(host,history,write):
    if not write:
        return
    _,client=clients(host,('mapper',))
    endpoints=['/projects','/projects/9/shares','/projects/9/views','/projects/9/views/64/buckets',
        '/projects/9/tasks','/projects/9/teams','/projects/9/users','/projects/9/webhooks',
        '/tasks','/labels','/teams','/notifications','/compass/spaces',
        '/notes','/tokens','/user/bots']
    data={}
    for path in endpoints:
        def get(params):
            return client.get(host+'/v2'+path,params=params,timeout=10)
        default=get({})
        assert default.status_code==200,(path,default.status_code)
        result=[]
        for key in ('page','per_page'):
            empty=get({key:''})
            if empty.status_code==200:
                for k in ('page','per_page','total','total_pages'):
                    assert default.json().get(k)==empty.json().get(k),(path,k)
            result += [empty.status_code, get({key:'0'}).status_code]
        assert result==[200,422,200,422],(path,result)
        data[path]=result
    assert len(data)==16
    if history:
        assert data==history[0]
    history.append(data)
    print('PASS 16 lists and default/empty/zero pagination in both fields',flush=True)


if __name__=='__main__':
    rehearse(run, compass=True)
