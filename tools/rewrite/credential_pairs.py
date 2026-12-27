"""Actual .81 and candidate credentials on one disposable PostgreSQL copy.

Only check response metadata and state. No request headers, raw keys, response
objects, API credentials or database digests are recorded in output.
"""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import os

import requests

from link_records import exchange
from record_options import boot
from restore import database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import sql

DAV = '/user/settings/token/caldav'
API = '/tokens'
TEST = '/token/test'


def call(base, actor, path, method='GET', status=200, data=None):
    response = actor.request(method, base+'/v2'+path, json=data,
                             allow_redirects=False, timeout=12)
    assert response.status_code == status, (path, method, status, response.status_code)
    if status == 204:
        assert not response.content
    return response


def bearer(secret=None):
    s = requests.Session()
    s.trust_env = False
    if secret:
        s.headers['Authorization'] = 'Bearer '+secret
    return s


def probe(base, actor, status):
    for verb in ('GET','POST'):
        r=call(base,actor,TEST,verb,status)
        if status==200:
            assert r.json()['message']=='ok'
            assert 'token' not in r.json()
            assert 'Set-Cookie' not in r.headers


def basic(base, secret, code):
    with bearer() as client:
        response=client.options(base.removesuffix('/api')+'/dav/',
                                auth=('mapper',secret),timeout=10,allow_redirects=False)
        assert response.status_code==code, ('DAV',code,response.status_code)


def row(db, table, i):
    assert table in ('api_tokens', 'user_tokens') and type(i) is int and i>0
    return sql(db,f'SELECT xmin::text FROM {table} WHERE id={i}')


def exercise(db, base, rust, previous, write):
    request, owner, reader=clients(base,('mapper','reader'))
    uid=request('/user')['id']
    probe(base,owner,200)
    with bearer() as anon:
        probe(base,anon,401)
        for path in (API,DAV):
            call(base,anon,path,status=401)
            call(base,anon,path,'POST',401,{})
            call(base,anon,path+'/1','DELETE',401)
    for api,dav in previous:
        probe(base,bearer(api['token']),401)
        basic(base,dav['token'],401)
    if not write:
        print('PASS original service rejects all previously revoked credentials')
        return
    assert not call(base,owner,API).json()['items']
    assert not call(base,owner,DAV).json()['items']
    share=request('/projects/9/shares',dict(name='Temporary viewer',permission=0),status=201)
    link=exchange(base,share)
    probe(base,link,200)
    call(base,owner,'/projects/9/shares/'+str(share['id']),'DELETE',204)
    probe(base,link,400 if rust else 200)
    key=None
    issued=[]
    for i in range(2):
        payload={'title':'Synthetic access '+str(i),'permissions':{'tasks':['read_one']},
                 'expires_at':(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()}
        api=call(base,owner,API,'POST',201,payload).json()
        dav=call(base,owner,DAV,'POST',201).json()
        issued.append((api,dav))
        aid,did=int(api['id']),int(dav['id'])
        assert api['owner_id']==uid and api['permissions']==payload['permissions']
        assert sql(db,f'SELECT token_sha256 FROM api_tokens WHERE id={aid}')==hashlib.sha256(
            api['token'].encode()).hexdigest()
        assert len(dav['token'])==64
        assert sql(db,f"SELECT count(*) FROM user_tokens WHERE kind=4 AND user_id={uid} AND id={did} AND token LIKE '$2%'")=='1'
        key=bearer(api['token'])
        probe(base,key,200)
        probe(base,bearer(dav['token']),401)
        basic(base,dav['token'],200)
        for path,table,j,denied in [(API,'api_tokens',aid,403),(DAV,'user_tokens',did,204)]:
            before=row(db,table,j)
            assert before
            call(base,reader,path+'/'+str(j),'DELETE',denied)
            assert row(db,table,j)==before
            assert not call(base,reader,path).json()['items']
            call(base,key,path,status=401)
    for index,path in enumerate((API,DAV)):
        found=[]
        for page in [1,2,3]:
            res=call(base,owner,f'{path}?per_page=1&page={page}')
            data=res.json()
            assert data['total']==2 and data['total_pages']==2 and data['page']==page
            assert all(not x.get('token') for x in data['items'])
            assert all(pair[index]['token'] not in res.text for pair in issued)
            found.extend(x['id'] for x in data['items'])
        assert sorted(found)==sorted(x[index]['id'] for x in issued)
    print('PASS test endpoint, route isolation, issuance, pagination and cross-owner attempts',flush=True)
    return issued


def revoke(db, base, issued):
    _,owner=clients(base,('mapper',))
    for api,dav in issued:
        key=bearer(api['token'])
        probe(base,key,200)
        basic(base,dav['token'],200)
        for table,path,j in [('api_tokens',API,api['id']),('user_tokens',DAV,dav['id'])]:
            call(base,owner,path+'/'+str(j),'DELETE',204)
            assert not row(db,table,j)
        probe(base,key,401)
        basic(base,dav['token'],401)
    print('PASS peer consumes prior credentials, revokes and verifies immediately',flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        archive=root/'reference.dump'
        digest=dump('reference',archive)
        restore(db,archive,digest)
        files=root/'files'
        files.mkdir()
        revoked=[]
        for i,rust in enumerate([False,True,False]):
            print('Reading', 'candidate' if rust else '.81',flush=True)
            with boot(rust,db,files) as base:
                if i:
                    revoke(db,base,batch)
                    revoked.extend(batch)
                batch=exercise(db,base,rust,revoked,i<2)


if __name__=='__main__':
    main()
