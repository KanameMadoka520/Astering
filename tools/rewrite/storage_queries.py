"""Public SDK contract of private storage filters and confirmations on a fresh pair."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import requests

from restore import database, dump, restore, new, old, verify_lab
from roundtrip import clients
from media_lifecycle import PNG
from traffic_http import sql


def run(host,db,folder):
    _,owner,other=clients(host,('mapper','reader'))
    root=host+'/v2/user/storage'
    name='清点.draw.png'
    upload=owner.post(host+'/v2/drive/files',files={'file':(name,PNG,'image/png')},timeout=10)
    assert upload.status_code==200
    fid=upload.json()['file_id']
    action={'kind':'file','id':str(fid),'revision':'1','action':'trash'}
    preview='/cleanup/preview'
    execute='/cleanup/execute'
    tickets={'tokens':['not-issued'],'confirm':True}
    anon=requests.Session()
    anon.trust_env=False
    def read(path,**params):
        return owner.get(root+path,params=params,timeout=10)
    def post(path,body,client=owner):
        return client.post(root+path,json=body,timeout=10)
    def snapshot():
        return (sql(db,f"SELECT xmin,revision FROM drive_files WHERE file_id={fid}"),
                (folder/str(fid)).read_bytes())
    before=snapshot()
    for path in ('','/files','/conversations'):
        resp=read(path)
        assert resp.status_code==200 and 'no-store' in resp.headers['Cache-Control']
        assert anon.get(root+path,timeout=10).status_code==401
        r=other.get(root+path,timeout=10)
        assert r.status_code==200 and name not in r.text and 'no-store' in r.headers['Cache-Control']
        if not path:
            continue
        tests={'page':['','1','1000000','1000001','0','-1','abc'],
               'per_page':['','1','100','101','0','1.2'],
               'scope':['','active','all','unknown'], 'order_by':['','asc','desc','other'],
               'sort_by':['','bytes','bad'], 'q':['','文'*255,'文'*256]}
        tests.update({'category':['','previews','all','bad']} if path=='/files' else {'running':['','idle','bad']})
        for key,values in tests.items():
            responses=[read(path,**{key:value}) for value in values]
            successes={'page':3,'per_page':3,'scope':3,'order_by':3,'sort_by':2,
                       'q':2,'category':3,'running':2}[key]
            expected=[200]*successes+[422]*(len(values)-successes)
            assert [r.status_code for r in responses]==expected,(path,key,[r.status_code for r in responses])
            if key!='q':
                default=resp.json()
                for attr in ('as_of','total_bytes'):
                    default.pop(attr,None)
                actual=responses[0].json()
                for attr in ('as_of','total_bytes'):
                    actual.pop(attr,None)
                assert actual==default,(path,key,'non-default empty query')
        print('PASS',path,'empty filters, enum, pagination and Unicode query limits',flush=True)
    for path,body in ((preview,{'items':[action]}),(execute,tickets)):
        assert post(path,body,anon).status_code==401
    forbidden=post(preview,{'items':[action]},other)
    assert forbidden.status_code==200 and name not in forbidden.text
    assert not forbidden.json()['items'][0]['allowed']
    r=post(preview,{'items':[action]})
    assert r.status_code==200
    token=r.json()['items'][0]['token']
    assert token and 'no-store' in r.headers['Cache-Control']
    denied=post(execute,{'tokens':[token],'confirm':True},other)
    assert denied.status_code==200 and denied.json()['completed']==0
    invalid=post(execute,{'tokens':[token],'confirm':False})
    assert invalid.status_code==400
    for target,cases in [(preview,[{},[],{'items':[]},{'items':[action]*51},{'items':[action]*2},
        {'items':[action|{'id':fid}]},{'items':[action|{'kind':'other'}]},{'items':[action|{'extra':1}]},
        {'items':[action],'extra':1},{'items':[action],'$schema':'example'}]),
        (execute,[{},[],{'tokens':[], 'confirm':True},{'tokens':['fake']*51,'confirm':True},
          {'tokens':['fake']},{'tokens':['fake'],'confirm':None},tickets|{'extra':1},tickets|{'$schema':'example'}])]:
        expected=([422]*4+[400]+[422]*4+[200]) if target==preview else [422]*7+[200]
        result=[post(target,body).status_code for body in cases]
        assert result==expected,(target,result)
        print('PASS',target,'confirmation, shape, duplicate, schema and length checks',flush=True)
    assert before==snapshot()
    r=post(execute,{'tokens':[token],'confirm':True})
    assert r.status_code==200 and r.json()['completed']==1 and r.json()['freed_bytes']==0
    assert snapshot()[0]!=before[0] and snapshot()[1]==PNG
    print('PASS cross-account and anonymous denies, explicit trash, original retained',flush=True)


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
                run(base,db,files)


if __name__=='__main__':
    main()
