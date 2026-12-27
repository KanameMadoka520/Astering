"""Private schedule, draft secrecy and publication through both HTTP services."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import requests
from concurrent.futures import ThreadPoolExecutor

from restore import database, dump, restore, new, old, verify_lab
from roundtrip import clients


def page(host,slug='mini-page',status=200):
    public=requests.Session()
    public.trust_env=False
    r=public.get(host+'/v2/public/'+slug,timeout=10)
    assert r.status_code==status,(slug,r.status_code)
    if status==200:
        assert 'no-store' in r.headers.get('Cache-Control','')
        assert not {'sources','user','tasks','id'} & set(r.json())
        assert 'project_id' not in r.text and 'PRIVATE' not in r.text
        return r.json()


def exercise(host):
    _,owner,other=clients(host,('mapper','reader'))
    root=host+'/v2/showcase'
    settings=root+'/settings'
    def post(path,draft,actor=owner):
        return actor.post(root+'/'+path,json=draft,timeout=12)
    def state():
        result=owner.get(settings,timeout=10)
        assert result.status_code==200
        return result.json()
    template=state()['draft']|dict(slug='private-lab')
    def send(change):
        return post('settings',template|change).status_code
    fields=dict(slug='A B',intro='中'*501,content='d'*80001,title='a'*101,format='x',days=32,
                start_hour=24,end_hour=25,weekdays=[1]*8,projects=[dict(id=0,alias='',mode='busy')],
                tasks=[dict(id=-1,alias='',hidden=False)])
    for name,cases in [('schema',[{k:v} for k,v in fields.items()]),
            ('domain',[{'weekdays':[7]},{'weekdays':[-1]},{'content':'界'*30000},
                       {'start_hour':12,'end_hour':12}]),
            ('other',[{'$schema':1},{'wrong':1},{'projects':[[9,'abc','busy']]},
                      {'tasks':[[1,'x',False]]},{'projects':[dict(id=9,alias='',mode='busy')]*2}])]:
        actual=[send(v) for v in cases]
        expected={'schema':[422]*len(fields),'domain':[400]*4,'other':[200,422,422,422,400]}
        assert actual==expected[name],(name,actual)
    for name,fn in [('omit', lambda k:{a:b for a,b in template.items() if a!=k}),
                    ('null',lambda k:template|{k:None})]:
        for k in sorted(template):
            code=post('settings',fn(k)).status_code
            assert code==(400 if k in ('days','end_hour','format','slug') else 200),(name,k,code)
    for slug,code in [('AA',404),('---',404),('a'*49,422)]:
        page(host,slug,code)
    for endpoint in ['settings','preview','publish','unpublish']:
        actual=[post(endpoint,b).status_code for b in (template,[],{},None)]
        assert actual==([200]*4 if endpoint=='unpublish' else [200,422,400,400]),(endpoint,actual)
    print('PASS omitted, null and invalid fields, slug grammar and publication endpoints')

    for key,cases in [('projects',[{}, {'id':9,'mode':'hidden'},{'id':9},{'id':9,'mode':None},
            {'id':9,'alias':None,'mode':'titles'},{'id':9,'mode':'bad'},None]),
            ('tasks',[{}, {'id':1},{'id':0},{'id':1,'hidden':None},None])]:
        actual=[send({key:[item]}) for item in cases]
        expected=[400,200,400,400,200,422,422] if key=='projects' else [200,200,422,200,422]
        assert actual==expected,(key,actual)
    data={'slug':'mini-page','days':7,'end_hour':21,'format':'markdown'}
    r=post('publish',data)
    assert r.status_code==200,r.status_code
    values=r.json()['published']
    assert all(values[key] is None for key in ('weekdays','tasks','projects'))
    assert values['start_hour']==0 and not page(host)['free']
    assert post('settings',data|dict(title='PRIVATE DRAFT')).status_code==200
    assert state()['draft']['title']=='PRIVATE DRAFT'
    assert page(host)['title']==''
    assert post('publish',data,other).status_code==400
    assert other.get(settings,timeout=12).json()['published'] is None
    assert post('unpublish',{},other).status_code==200
    assert page(host)['title']==''
    assert post('unpublish',{}).status_code==200
    page(host,status=404)
    assert state()['draft']['title']=='PRIVATE DRAFT'
    assert post('publish',data).status_code==200
    print('PASS omitted availability, private draft, occupied slug and unpublish retain privacy')


def transferred(host):
    _,owner=clients(host,('mapper',))
    state=owner.get(host+'/v2/showcase/settings',timeout=10)
    assert state.status_code==200,state.status_code
    assert state.json()['published']['slug']=='mini-page'
    assert all(state.json()['published'][key] is None for key in ('weekdays','tasks','projects'))
    assert page(host)['free']==[]
    print('PASS cold read of previous service publication and null list fields')


def race(a,b):
    _,first=clients(a,('mapper',))
    _,second=clients(b,('reader',))
    def publish(host,client,name):
        body=dict(slug='same-address',format='html',title=name,days=1,end_hour=12)
        return client.post(host+'/v2/showcase/publish',json=body,timeout=10).status_code
    with ThreadPoolExecutor(2) as pool:
        results=[pool.submit(publish,a,first,'first'),pool.submit(publish,b,second,'second')]
        codes=[r.result() for r in results]
    assert sorted(codes)==[200,400],codes
    winner=codes.index(200)
    for host in (a,b):
        assert page(host,'same-address')['title']==('first','second')[winner]
    host,client=((a,first),(b,second))[winner]
    assert client.post(host+'/v2/showcase/unpublish',json={},timeout=10).status_code==200
    for host in (a,b):
        page(host,'same-address',404)
    print('PASS two processes share publication lock, observe change and revoke')


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work,database('a') as db:
        archive=Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        files=Path(work)/'files'
        files.mkdir()
        with old(db,files) as base:
            exercise(base)
        with new(db,files) as base:
            transferred(base)
            exercise(base)
        with old(db,files) as base:
            transferred(base)
        with new(db,files) as a, new(db,files) as b:
            race(a,b)


if __name__=='__main__':
    main()
