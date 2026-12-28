"""Public capabilities and database readiness. Only disposable lab deployments."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from contextlib import ExitStack
import subprocess
import os
import time
import requests

from postgres_versions import database as postgres, candidate, BINARY
from restore import database, dump, restore, new, old, verify_lab

def inspect(host):
    client=requests.Session()
    client.trust_env=False
    def read(path):
        result=client.get(host+path,timeout=10)
        assert not result.cookies and result.status_code==200,(path,result.status_code)
        data=result.json()
        data.pop('$schema',None)
        return data
    info=read('/v2/info')
    other=read('/v1/info')
    assert info==other
    expected=set('allow_icon_changes auth available_migrators caldav_enabled concurrent_writes demo_mode_enabled email_reminders_enabled enabled_background_providers enabled_pro_features frontend_url legal link_sharing_enabled max_file_size max_items_per_page motd public_teams_enabled task_attachments_enabled task_comments_enabled totp_enabled user_deletion_enabled version webhooks_enabled'.split())
    if info["version"].startswith("3."):
        expected.update({'astering_modules','routine_check_in_guards','routine_progress_guards'})
        assert info['routine_check_in_guards'] is True
        assert info['routine_progress_guards'] is True
        assert info['astering_modules']==['administration','invitations','time_tracking']
    assert info.keys()==expected, sorted(info.keys()^expected)
    assert set(info['auth'])=={'local','ldap','openid_connect'}
    # An obsolete cookie or header should not poison anonymous bootstrapping.
    for path in ['/v2/info','/v2/health']:
        resp=client.get(host+path,headers={'Authorization':'Bearer expired'},timeout=8)
        assert resp.status_code==200 and not resp.cookies,(path,resp.status_code)
        data=resp.json()
        data.pop('$schema',None)
        assert data==(info if path.endswith('/info') else {'status':'OK'})
    health=read('/v2/health')
    assert health=={'status':'OK'},list(health)
    return info

def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work,database('a') as db:
        files=Path(work)/'files'
        files.mkdir()
        archive=Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        with old(db,files) as base:
            expected=inspect(base)
        with new(db,files,enable_registration=True) as base:
            actual=inspect(base)
            assert actual.pop('version').startswith('3.')
            assert '2.7.1' in expected.pop('version')
            assert actual.pop('astering_modules')==['administration','invitations','time_tracking']
            assert actual.pop('routine_check_in_guards') is True
            assert actual.pop('routine_progress_guards') is True
            assert expected==actual
        print('PASS v1/v2 public info, 22 fields and anonymous health, stale credentials',flush=True)
        with new(db,files,restricted=True) as base:
            locked=inspect(base)
            assert not locked['auth']['local']['registration_enabled']
            assert locked['auth']['local']['enabled']
            for key in ('task_comments_enabled','task_attachments_enabled','email_reminders_enabled'):
                assert not locked[key]
            assert locked['legal']['privacy_policy_url']=='https://legal.example.test/private'
            # Public metadata preserves operator values. The web client filters links.
            assert locked['legal']['imprint_url']=='javascript:alert(1)'
            assert 'maintenance' in locked['motd']
        print('PASS disabled registration, feature flags and operator-supplied legal metadata',flush=True)

    # Stop only this function's disposable PostgreSQL container while the test
    # server is still running. Neither the fixture lab nor production is paused.
    with TemporaryDirectory() as work,ExitStack() as servers:
        with postgres('18',statistics=True) as (ip,sql):
            env={'DATABASE_URL':f"postgres://lab:{os.environ['LAB_PASSWORD']}@{ip}:5432/synthetic",
                 'ASTERING_SERVICE_SECRET':os.environ['LAB_SECRET'],
                 'ASTERING_SERVICE_PUBLICURL':'http://127.0.0.1:13456/',
                 'ASTERING_FILES_BASEPATH':work}
            init=subprocess.run([BINARY,'migrate','init'],env=env,capture_output=True,timeout=60)
            assert init.returncode==0
            sql('CREATE EXTENSION pg_stat_statements')
            base=servers.enter_context(candidate(env))
            def health(_):
                r=requests.get(base+'/v2/health',timeout=6)
                assert os.environ['LAB_PASSWORD'] not in r.text and 'postgres://' not in r.text
                return r.status_code
            def burst(code):
                with ThreadPoolExecutor(max_workers=12) as pool:
                    statuses=list(pool.map(health,range(24)))
                assert set(statuses)=={code},sorted(set(statuses))
            # The server startup already made a health request. A reset
            # between PREPARE and EXECUTE can turn SELECT $1 into SELECT 1
            # in pg_stat_statements, despite the identical query identifier.
            # Measure the delta, keeping the prepared statement's entry alive.
            def calls():
                return int(sql("SELECT coalesce(sum(calls),0) FROM pg_stat_statements "
                               "WHERE query IN ('SELECT $1','SELECT 1') AND dbid="
                               "(SELECT oid FROM pg_database WHERE datname=current_database())"))
            time.sleep(1.05)
            before=calls()
            assert before>=1,before
            burst(200)
            probes=calls()-before
            assert probes==1,probes
            print('PASS 24 concurrent health reads, one SQL readiness query',flush=True)
        time.sleep(1.05)
        burst(500)
        response=requests.get(base+'/v2/info',timeout=6)
        assert response.status_code==200 and response.json()['version'].startswith('3.')
        print('PASS dedicated database gone, readiness fails and public capabilities still available',flush=True)


if __name__=='__main__':
    main()
