"""Fresh .81-compatible install, upgrades and fail-closed rollback in private databases."""
from pathlib import Path
import tempfile
import subprocess as sp
import os
from restore import database, verify_lab, old, new, psql, out, ROOT, dump, restore, manifest
from roundtrip import clients
from schema import snapshot


def run(db, files):
    def sql(text):
        return out(*psql, db, '-c', text).strip()

    def cli(*args, fail=False, password=None):
        env={'DATABASE_URL':f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
             'ASTERING_SERVICE_SECRET':os.environ['LAB_SECRET'],
             'ASTERING_SERVICE_PUBLICURL':'http://127.0.0.1:13456/',
             'ASTERING_FILES_BASEPATH':str(files)}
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
