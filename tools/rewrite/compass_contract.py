"""Private Compass input boundaries, revisions, metadata and access across both engines."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os

from restore import database, dump, restore, new, old, verify_lab
from roundtrip import clients
from traffic_http import sql

SPACE={'title':'轨道', 'theme':'solar'}
ENTRY={'title':'回看地球', 'kind':'note','theme':'inherit','state':'active'}

def exercise(host, db, rust):
    _,owner,other=clients(host,('mapper','reader'))
    root=host+'/v2/compass'
    spaces=root+'/spaces'
    def post(path,body):
        return owner.post(path,json=body,timeout=10)
    r=post(spaces,SPACE)
    assert r.status_code==201
    space=spaces+'/'+str(r.json()['id'])
    entries=space+'/entries'
    def make():
        resp=post(entries,ENTRY)
        assert resp.status_code==201,resp.status_code
        return root+'/entries/'+str(resp.json()['id'])
    ep=make()
    for path in [spaces,entries]:
        defaults=[{}, {'title':'只有标题'}, {'title':'标题','theme':''},{'title':None},
            {'title':'标题','revision':None},{'title':'标题','description':'foo'},{'title':'标题','id':'123'},
            {'title':'标题','created':'x'},{'title':'标题','created_by_id':0}, {'title':'标题','updated_by_id':0}]
        actual=[post(path,x).status_code for x in defaults]
        assert actual==[400,201,422,400,201,422,422,422]+([422,422] if path==spaces else [201,201]), actual
    patch_codes=[]
    for patch in [{'title':None},{'unknown':None},{'subtitle':None},{'pinned':True},{'theme':None},{'tags':None}]:
        tmp=make()
        response=owner.patch(tmp,json=patch,headers={'Content-Type':'application/merge-patch+json'},timeout=10)
        patch_codes.append(response.status_code)
    assert patch_codes==[400,304,200,200,400,200],patch_codes
    tmp=make()
    restores=[post(tmp+'/revisions/1/restore',x).status_code for x in [
      {'expected_revision':1,'unknown':1},{'expected_revision':1,'$schema':'example'},
      {'expected_revision':0},{'expected_revision':None},{}]]
    assert restores==[422,200,422,422,422],restores
    for path,fields,changes in [
        (spaces,SPACE,[{'title':''},{'title':'  '},{'title':'界'*81},{'motto':'文'*601},
        {'theme':'new'},{'revision':-1},{'team_id':-1},{'background_focus_x':-1},
        {'background_focus_y':101},{'background_scrim':'none'},{'unknown':0},{'motto':None},
        {'id':2,'owner_id':3,'max_permission':1},{'$schema':123}]),
        (entries,ENTRY,[{'title':''},{'title':'  '},{'title':'界'*201},{'subtitle':'x'*601},
        {'tags':['t']*25},{'tags':['a'*41]},{'tags':['a\nb']},{'category':'x'*81},
        {'kind':'other'},{'theme':'new'},{'state':'inbox'},{'revision':-1},{'unknown':1},
        {'tags':None},{'pinned':None},{'space_id':42,'updated_by_id':3},{'$schema':123}])
    ]:
        results=[]
        for change in changes:
            response=post(path,fields|change)
            results.append(response.status_code)
        expected=([422,400]+[422]*9+[201]*3 if path==spaces else
                  [422,400]+[422]*3+[400,400]+[422]*6+[201]*4)
        assert results==expected,results
    print('PASS field limits, nulls, guarded restores and defaults')
    for path,fields in ((space,SPACE),(ep,ENTRY)):
        for fmt,changes in [('application/merge-patch+json',[{}, {'title':fields['title']},
            {'revision':1},{'unknown':True},{'owner_id':666},{'theme':'invalid'}]),
            ('application/json-patch+json',[[],[{'op':'test','path':'/revision','value':1}],
            [{'op':'test','path':'/revision','value':7}],
            [{'op':'replace','path':'/title','value':fields['title']}],
            [{'op':'add','path':'/unknown','value':'x'}]])]:
            responses=[]
            for patch in changes:
                response=owner.patch(path,json=patch,headers={'Content-Type':fmt},timeout=12)
                responses.append(response.status_code)
            expected=([304,304,304,422,200 if path==space else 422,422] if 'merge' in fmt else
                      [304,304,422,304,422])
            assert responses==expected,responses
        response=owner.get(path,timeout=10)
        before=response.json()
        tag=response.headers.get('etag')
        assert tag
        for match in ('"stale"',tag):
            change={**before,'title':'空间记录'}
            r=owner.put(path,json=change,headers={'If-Match':match},timeout=10)
            assert r.status_code==(409 if match==tag else 200),r.status_code
        saved=owner.get(path,timeout=10)
        assert saved.json()['revision']==2 and saved.json()['title']=='空间记录'
        guard={'If-None-Match':saved.headers['etag']}
        assert owner.get(path,headers=guard,timeout=10).status_code==304
        assert other.get(path,headers=guard,timeout=10).status_code==403
        assert other.put(path,json=saved.json(),timeout=10).status_code==403
    for key in ('','0','-1','abc'):
        assert owner.delete(ep,params={'revision':key},timeout=10).status_code==422
    print('PASS unchanged PATCH, conditional visibility, immutable fields and stale writes')
    history=ep+'/revisions'
    restore_path=history+'/1/restore'
    for path in (entries,space+'/topics',history,history+'/1'):
        assert other.get(path,timeout=10).status_code==403
    assert other.post(restore_path,json={'expected_revision':2},timeout=10).status_code==403
    assert other.delete(ep,params={'revision':2},timeout=10).status_code==403
    assert owner.get(history,timeout=10).json()['total']==2
    assert owner.get(history+'/1',timeout=10).json()['title']==ENTRY['title']
    assert post(restore_path,{'expected_revision':1}).status_code==409
    assert owner.delete(ep,params={'revision':2},timeout=10).status_code==400
    change=owner.patch(ep,json={'state':'trashed','revision':2},
                       headers={'Content-Type':'application/merge-patch+json'},timeout=10)
    assert change.status_code==200 and change.json()['revision']==3
    restored=post(restore_path,{'expected_revision':3})
    assert restored.status_code==200,restored.status_code
    article=restored.json()
    assert article['state']=='trashed' and article['revision']==4 and article['title']==ENTRY['title']
    assert owner.delete(ep,params={'revision':3},timeout=10).status_code==409
    assert owner.delete(ep,params={'revision':4},timeout=10).status_code==204
    assert owner.get(ep,timeout=10).status_code==404
    assert sql(db,f"SELECT count(*) FROM compass_revisions WHERE entry_id={int(article['id'])}")=='0'
    print('PASS private history, restore retains trash state, stale and final deletion, SQL readback')
    row=post(entries,ENTRY|dict(category='天幕',tags=['90%','__','90%'],pinned=True,
                                  content='<p>恒星亮度 90%</p>'))
    assert row.status_code==201
    saved_id=row.json()['id']
    assert row.json()['tags']==['90%','__']
    for params in [dict(q='%'),dict(q='恒星'),dict(category='天幕'),dict(tag='__'),
                   dict(tag='90%',state='all'),dict(pinned='true',per_page=1,sort='title',category='天幕')]:
        page=owner.get(entries,params=params,timeout=10)
        assert page.status_code==200,(params,page.status_code)
        data=page.json()
        assert data['items'][0]['id']==saved_id and 'content' not in data['items'][0],params
    assert owner.get(entries,params={'tag':'_'},timeout=10).json()['total']==0
    assert owner.get(space+'/topics',timeout=10).json()['tags']
    for param in ('kind','state','sort','pinned'):
        denied=owner.get(entries,params={param:'bad'},timeout=10)
        assert denied.status_code==422,(param,denied.status_code)
    print('PASS literal search, exact tags, lightweight list, topics and invalid filters')
    if rust:
        reject_composite_copy(owner,make())


def reject_composite_copy(owner,ep):
    headers={'Content-Type':'application/json-patch+json'}
    for source,value in [('/content','文'*10000),('/tags',['abc']),('/subtitle',{'nested':1}),
                         ('/quote',['array']),('/quote','long'*5000)]:
        docs=[{'op':'add','path':source,'value':value},
              {'op':'copy','from':source,'path':'/tags/-'},
              {'op':'remove','path':'/tags/0'},{'op':'add','path':'/title','value':'reject'}]
        assert owner.patch(ep,json=docs,headers=headers,timeout=10).status_code==422,source
    result=owner.get(ep,timeout=10).json()
    assert result['revision']==1 and result['title']==ENTRY['title']
    doc=[{'op':'copy','from':'/title','path':'/tags/-'}]
    result=owner.patch(ep,json=doc,headers=headers,timeout=10)
    assert result.status_code==200 and result.json()['tags']==[ENTRY['title']]
    print('PASS sequential patch bounds, scalar copy and atomic rejection')

def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work,database('a') as db:
        files=Path(work)/'files'
        files.mkdir()
        archive=Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        for server in (old,new):
            print(server.__name__,flush=True)
            with server(db, files) as base:
                exercise(base,db,server is new)

if __name__=='__main__':
    main()
