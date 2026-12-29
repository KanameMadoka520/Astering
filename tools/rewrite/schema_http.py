"""Fresh .81-compatible install, upgrades and fail-closed rollback in private databases."""
from pathlib import Path
import tempfile
import subprocess as sp
import os
import json
from secrets import token_urlsafe
from restore import database, verify_lab, old, new, psql, out, ROOT, dump, restore, manifest
from roundtrip import clients
from schema import snapshot


def run(db, files):
    def sql(text):
        return out(*psql, db, '-c', text).strip()

    def cli(*args, fail=False, password=None, modules=None):
        env={'DATABASE_URL':f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
             'ASTERING_SERVICE_SECRET':os.environ['LAB_SECRET'],
             'ASTERING_SERVICE_PUBLICURL':'http://127.0.0.1:13456/',
             'ASTERING_FILES_BASEPATH':str(files)}
        if modules is not None:
            env['ASTERING_MODULES']=modules
        r=sp.run([ROOT/'server/target'/os.environ.get('ASTERING_TEST_PROFILE','debug')/'astering',*args],
                 capture_output=True,text=True,env=env,input=password,timeout=60)
        assert not password or password.strip() not in r.stdout+r.stderr
        assert (r.returncode!=0)==fail,(args[0],r.returncode,(r.stdout+r.stderr)[-450:] if not password else '')
        return r.stdout+r.stderr

    def migrate(action,fail=False):
        result=cli('migrate',action,fail=fail)
        assert fail or 'base=.81' in result or 'empty' in result, result[-200:]
        return result

    assert 'Astering 3.' in cli('version')
    if sql("SELECT to_regclass('public.migration') is null")=='t':
        assert 'empty' in migrate('status')
        migrate('up',True)
        migrate('init')
        n=sql('SELECT count(*) FROM astering_schema_versions')
        assert int(n)>=3
        migrate('init',True)
        migrate('up')
        migrate('rollback-additions')
        assert snapshot(db)=={name.name:name.read_text().rstrip('\n') for name in (ROOT/'server/migrations/base').iterdir()}
        print('Fresh .81 DDL verified after rollback.',flush=True)
        migrate('up')
        with new(db,files) as base:
            import requests
            response=requests.get(base+'/v2/info',timeout=5)
            assert response.status_code==200
        with old(db,files):
            assert sql('SELECT count(*) FROM users')=='0'
            assert sql('SELECT count(*) FROM migration')=='169'
        print('Empty database init and dual boot passed.',flush=True)

        # A local operator can bootstrap a private deployment without
        # opening anonymous registration or creating an administrator.
        client=requests.Session()
        client.trust_env=False
        initial=token_urlsafe(21)
        replaced=token_urlsafe(21)

        def login(base,name,pw,success=True):
            r=client.post(base+'/v2/login',json={'username':name,'password':pw},timeout=15)
            if not success:
                assert r.status_code in (400,401,403,404,412,423),r.status_code
                return
            assert r.status_code==200,r.status_code
            return {'Authorization':'Bearer '+r.json()['token']}

        def private(base,auth,success=True):
            r=client.get(base+'/v2/projects',headers=auth,timeout=10)
            assert r.status_code in ((200,) if success else (401,403)),r.status_code
            if success:
                assert len([p for p in r.json()['items'] if p['id']>0])==1

        flags=('user','create','-u','bootstrap','-e','sample@example.test','--password-stdin')
        cli(*flags,password=initial+'\n')
        cli(*flags,password=initial+'\n',fail=True)
        row=json.loads(cli('user','list','-e','sample@example.test'))
        assert row['username']=='bootstrap' and row['status']==0 and row['is_admin'] is False
        assert set(row)=={'id','username','name','email','status','is_admin','created','updated','is_bot'}
        uid=str(row['id'])
        cli('user','set-admin',uid,'--admin',fail=True,modules='none')
        assert json.loads(cli('user','list'))['is_admin'] is False
        cli('user','delete',uid,'--now',fail=True)
        cli('user','change-status',uid,'--enable','--disable',fail=True)
        with new(db,files) as base:
            assert client.post(base+'/v2/register',json={},timeout=10).status_code==404
            auth=login(base,'bootstrap',initial)
            private(base,auth)
            cli('user','change-status',uid,'--disable')
            private(base,auth,False)
            login(base,'bootstrap',initial,False)
            cli('user','change-status',uid,'--enable')
            private(base,auth,False)
            auth=login(base,'bootstrap',initial)
            cli('user','reset-password',uid,'--direct','--password-stdin',password=replaced+'\n')
            private(base,auth,False)
            login(base,'bootstrap',initial,False)
            auth=login(base,'bootstrap',replaced)
            cli('user','update',uid,'-u','second','-e','second@example.test','-a','initials')
            private(base,auth,False)
        with old(db,files) as base:
            private(base,login(base,'second',replaced))
        assert cli('user','list','-e','sample@example.test',fail=True).strip() == 'User not found'
        assert json.loads(cli('user','list'))['email']=='second@example.test'
        cli('user','set-admin',uid,'--admin')
        assert json.loads(cli('user','list'))['is_admin'] is True
        cli('user','set-admin',uid,'--no-admin',fail=True)
        cli('user','change-status',uid,'--disable',fail=True)
        cli('user','delete',uid,'--now','--confirm',fail=True)
        sql('UPDATE users SET is_admin=false WHERE id='+uid)
        cli('user','delete',uid,'--now','--confirm')
        assert sql('SELECT count(*) FROM users')=='0'
        assert sql('SELECT count(*) FROM projects')=='0'
        assert sql('SELECT count(*) FROM astering_account_cleanup')=='0'
        print('Private bootstrap, password rotation, .81 login, revocation and last-admin veto passed.',flush=True)
        return
    before=manifest(db,files)
    migrate('init',True)
    migrate('status')
    migrate('up')
    migrate('up')
    revision=sql('SELECT digest FROM astering_schema_versions ORDER BY version LIMIT 1')
    assert len(revision)==64
    sql("UPDATE astering_schema_versions SET digest='drift' WHERE version='0001_reminders'")
    migrate('status',True)
    sql("UPDATE astering_schema_versions SET digest='"+revision+"' WHERE version='0001_reminders'")
    sql('INSERT INTO astering_account_cleanup(owner_id) VALUES(91500)')
    migrate('rollback-additions',True)
    assert sql("SELECT to_regclass('astering_webhook_outbox') IS NOT NULL")=='t'
    sql('DELETE FROM astering_account_cleanup WHERE owner_id=91500')
    migrate('rollback-additions')
    assert manifest(db,files)==before
    print('Upgrade, drift, pending-work veto and .81 manifest verified.',flush=True)
    migrate('up')
    with new(db,files) as base:
        req,owner,reader,editor,visitor=clients(base)
        p=req('/projects',{'title':'New during cutover'},who=visitor,status=201)
        task=req('/projects/'+str(p['id'])+'/tasks',{'title':'Keep this'},who=visitor,status=201)
    migrate('rollback-additions')
    with old(db,files) as base:
        req,owner,reader,editor,visitor=clients(base)
        assert req('/tasks/'+str(task['id']),who=visitor)['title']=='Keep this'
        req('/tasks/'+str(task['id']),who=reader,status=(403,404))
    print('Rollback preserves private tasks and authorization.',flush=True)


if __name__=='__main__':
    os.umask(0o077)
    verify_lab()
    for stage in 'ab':
        with tempfile.TemporaryDirectory() as work, database(stage) as db:
            files=Path(work)/'files'
            files.mkdir()
            if stage=='b':
                data=Path(work)/'base'
                restore(db,data,dump('reference',data))
            run(db,files)
