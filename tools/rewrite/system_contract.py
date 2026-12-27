"""Cross-version SMTP preferences. Temporary encrypted settings, no delivery."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import secrets
import subprocess as sp
from concurrent.futures import ThreadPoolExecutor
from restore import compose, database, dump, restore, lab, out, verify_lab, mapper_operator
from traffic_http import candidate, sql
from roundtrip import clients


@contextmanager
def legacy(db,files,uid):
    assert mapper_operator(db,uid)
    for path in (files,*files.rglob('*')):
        os.chown(path,1000,1000)
    box=out(*compose,'run','--rm','--pull','never','--no-deps','-d',
            '-e','ASTERING_DATABASE_DATABASE='+db,'-e','ASTERING_FILES_BASEPATH=/rehearsal',
            '-v',str(files)+':/rehearsal','-e',f'ASTERING_SETTINGS_ADMIN_IDS={uid}','baseline')
    try:
        base=f'http://{lab["address"](box)}:3456/api'
        lab['wait_for_service'](base)
        yield base
    finally:
        sp.run(['docker','stop','-t','5',box],check=True,stdout=sp.DEVNULL)


def check(base,files,rust):
    _,owner,other=clients(base,('mapper','reader'))
    root=base+'/v2/system'
    mail=root+'/mail-settings'
    access=root+'/settings-access'
    assert owner.get(access,timeout=10).json()['can_manage_mail']
    assert not other.get(access,timeout=10).json()['can_manage_mail']
    config=dict(enabled=False,host='mail.invalid',port=587,username='test',from_email='lab@example.test',
                auth_type='login',tls_mode='starttls',password='',clear_password=False,skip_tls_verify=False)
    # Delivery remains disabled throughout. Never pass secrets to assertions.
    credential=secrets.token_urlsafe(27)
    path=files/'.tcymc-smtp.enc'
    def read():
        r=owner.get(mail,timeout=10)
        assert r.status_code==200,r.status_code
        assert credential not in r.text and not r.json().get('password')
        return r.json()
    def save(body):
        if isinstance(body,dict):
            body={'revision':read()['revision']}|body
        before=path.read_bytes() if path.exists() else None
        r=owner.post(mail,json=body,timeout=10)
        assert credential not in r.text
        if r.status_code!=201:
            assert before==(path.read_bytes() if path.exists() else None)
        return r.status_code
    for name in ['null','omit']:
        def send(key):
            data=dict(config)
            if name=='null':
                data[key]=None
            else:
                del data[key]
            return save(data)
        for key in sorted(config):
            code=send(key)
            assert code==(400 if key in ('auth_type','tls_mode','port') else 201),(name,key,code)
    inputs=[{'revision':-1},{'revision':None},{'$schema':123},{'source':'other'},{'source':1},
            {'enabled':'yes'},{'host':'bad host'},{'from_email':'no email'},{'port':0},
            {'port':65536},{'username':'name\nline'},{'tls_mode':'none'},{'extra':1}]
    statuses=[save(config|v) for v in inputs]
    assert statuses==[409,409,201,422,422,422,400,400,422,422,400,422,422],statuses
    print('PASS optional fields, nulls, invalid types, formats and stale revision do not corrupt state')
    for route in [access,mail,root+'/status']:
        for client in (owner,other):
            r=client.get(route,timeout=10)
            assert r.status_code==(403 if client is other and route==mail else 200)
            if route==root+'/status':
                assert 'application' in r.json() and r.json()['healthy']
    denial=[other.post(mail,json=d,timeout=10).status_code for d in (config,[],{'extra':1})]
    assert denial==([403,403,403] if rust else [403,422,422]),denial
    print('PASS capability independent of account administration, ordinary users denied')
    path=files/'.tcymc-smtp.enc'
    assert save(config|dict(password=credential))==201
    stored=read()
    assert stored['has_password'] and path.exists() and credential.encode() not in path.read_bytes()
    assert save(config|dict(host='different.invalid'))==400
    assert save(config|dict(username='wrong'))==400
    assert read()==stored
    assert save(config)==201 and read()['has_password']
    assert save(config|dict(clear_password=True))==201 and not read()['has_password']
    assert save(config|dict(password=credential))==201
    print('PASS encrypted save, unchanged target, explicit clear, reject moving saved secret')
    return read()['revision']


def read_previous(base,revision):
    _,owner=clients(base,('mapper',))
    r=owner.get(base+'/v2/system/mail-settings',timeout=10)
    assert r.status_code==200,r.status_code
    data=r.json()
    assert data['has_password'] and data['revision']==revision and not data.get('password')
    print('PASS counterpart decrypts without showing the saved secret')


def race(a,b,revision):
    def write(host,title):
        _,client=clients(host,('mapper',))
        payload=dict(enabled=False,host='mail.invalid',port=587,username='test',from_email=f'{title}@example.test',
                auth_type='login',tls_mode='starttls',password='',clear_password=False,skip_tls_verify=False,
                revision=revision)
        return client.post(host+'/v2/system/mail-settings',json=payload,timeout=12).status_code
    with ThreadPoolExecutor(2) as pool:
        writes=[pool.submit(write,a,'first'),pool.submit(write,b,'second')]
        assert sorted(f.result() for f in writes)==[201,409]
    for base in (a,b):
        read_previous(base,revision+1)
    print('PASS two processes share one winning revision')



def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work,database('a') as db:
        target=Path(work)/'seed'
        restore(db,target,dump('reference',target))
        files=Path(work)/'files'
        files.mkdir()
        uid=int(sql(db,"SELECT id FROM users WHERE username='mapper'"))
        with legacy(db,files,uid) as base:
            revision=check(base,files,False)
        with candidate(db,files,SETTINGS_ADMIN_IDS=str(uid)) as root:
            base=root+'/api'
            read_previous(base,revision)
            data={'clear_password':True,'revision':revision,'enabled':False,'port':587,'auth_type':'none','tls_mode':'auto'}
            req,_=clients(base,('mapper',))
            req('/system/mail-settings',data,status=201)
            revision=check(base,files,True)
            with candidate(db,files,SETTINGS_ADMIN_IDS=str(uid)) as second:
                race(base,second+'/api',revision)
        with legacy(db,files,uid) as base:
            read_previous(base,revision+1)


if __name__=='__main__':
    main()
