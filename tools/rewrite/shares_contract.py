"""Cross-engine project link authorisation and revocation. Synthetic projects only."""
from uuid import uuid4
from concurrent.futures import ThreadPoolExecutor

from roundtrip import clients, rehearse


def run(host,history,write):
    req,owner,reader,editor,stranger=clients(host)
    for project,first,removed in history:
        path=project+'/shares'
        rows=req(path)['items']
        assert len(rows)==1 and rows[0]['id']==first
        assert req(path+'/'+str(first))['name']=='Archive'
        req(path+'/'+str(removed),status=404)
    if not write:
        return
    project='/projects/'+str(req('/projects',dict(title='公开排期',parent_project_id=9),status=201)['id'])
    path=project+'/shares'
    api=host+'/v2'+path

    def post(data):
        return owner.post(api,json=data,timeout=12)

    def inputs():
        data=[{}, {'name':None},{'password':None},{'permission':None},{'permission':-1},
              {'permission':3},{'permission':'1'},{'name':2},{'name':'文'*256},
              {'sharing_type':2},{'hash':'made-up'},{'id':40961},{'updated':'wrong'},
              {'shared_by':{}},{'$schema':'example'},{'unknown':0},[]]
        for body in data:
            r=post(body)
            code=r.status_code
            if code==201:
                item=r.json()
                assert item['hash']!='made-up' and item['id']!=40961 and item['sharing_type']==1
                assert not item['permission'] and not item.get('password')
            if code==400:
                assert r.json()['code']==9001
            if code==201:
                req(path+'/'+str(item['id']),method='DELETE',status=204)
            yield code
    actual=list(inputs())
    assert actual==[201,201,201,400,400,422,422,422,201,201,201,201,422,201,201,422,422],actual
    for key in ['page','per_page','q']:
        statuses=[owner.get(api,params={key:v},timeout=10).status_code
                  for v in ('','0','-1','abc','x'*501)]
        assert statuses==([200]*5 if key=='q' else [200]+[422]*4),(key,statuses)
    assert req(path)['total']==0
    first=req(path,{'name':'Archive'},status=201)
    secret=uuid4().hex
    second=req(path,{'name':'Release','password':secret,'permission':1},status=201)
    assert first['id']!=second['id'] and second['sharing_type']==2
    detail=path+'/'+str(second['id'])
    result=owner.get(host+'/v2'+detail,timeout=10)
    assert result.status_code==200 and result.json()['max_permission']==2
    assert secret not in result.text and secret not in owner.get(api,timeout=10).text
    tag=result.headers['etag']
    cached={'If-None-Match':tag}
    assert owner.get(host+'/v2'+detail,headers=cached,timeout=10).status_code==304
    for user in [reader,editor,stranger]:
        req(path,who=user,status=403)
        req(path,{'name':'private'},who=user,status=403)
        assert user.get(host+'/v2'+detail,headers=cached,timeout=10).status_code==403
        req(detail,method='DELETE',who=user,status=403)
    assert req(path)['total']==2
    by_name=req(path+'?q=Release')
    assert [r['id'] for r in by_name['items']]==[second['id']]
    # Baseline counts hashes instead of matching names. Rust uses the same
    # name predicate for rows and total, so a filter has reachable pages.
    assert by_name['total']==(1 if history else 0)
    assert req(path+'?per_page=1&page=2')['items'][0]['id']==second['id']
    wrong='/projects/10/shares/'+str(second['id'])
    req(wrong,status=404)
    req(wrong,method='DELETE',status=404)
    assert req(detail)['id']==second['id']
    req(detail,method='DELETE',status=204)
    assert owner.get(host+'/v2'+detail,headers=cached,timeout=10).status_code==404
    assert req(path)['total']==1
    if history:
        # Parallel requests on two unrelated HTTP sessions for the same account.
        _,sibling=clients(host,('mapper',))
        race=req(path,{'name':'Race'},status=201)
        url=api+'/'+str(race['id'])
        with ThreadPoolExecutor(2) as pool:
            result=sorted(pool.map(lambda c:c.delete(url,timeout=10).status_code,[owner,sibling]))
        assert result==[204,404],result
        assert req(path)['total']==1
    history.append((project,first['id'],second['id']))
    print('PASS project ACL, representation, revocation and SQL scope')


if __name__=='__main__':
    rehearse(run)
