"""Read-only .81 bridge, transaction rehearsal, HTTP verification and downgrade."""
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile

from restore import ROOT,candidate_binary,verify_lab,database,old,new,check,write,manifest,psql,out
from source_engines import exercise,IMAGES


def transfer(version,source,files,rows,sql):
    with database('c') as db, tempfile.TemporaryDirectory() as work:
        stage=Path(work)/'private'
        filecopy=stage/'files'
        url=f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}"
        env={'TRANSFER_TARGET_URL':url,'TRANSFER_SOURCE_FILES':str(files),'TRANSFER_STAGE':str(stage)}
        if version=='sqlite':
            env['TRANSFER_SQLITE_FILE']=str(source)
        else:
            env.update(TRANSFER_MYSQL_HOST=source,TRANSFER_MYSQL_DB='synthetic',
                       TRANSFER_MYSQL_USER='lab',TRANSFER_MYSQL_PASSWORD=os.environ['LAB_PASSWORD'],
                       TRANSFER_NETWORK='isolated-lab')
        exe=Path(os.environ.get('CARGO_TARGET_DIR',ROOT/'server/target'))/'debug'/'astering-source-transfer'
        def run(action,fail=False):
            command=[exe,action] if action.endswith("-files") else [exe,version,action]
            result=sp.run(command,env=env,capture_output=True,text=True,timeout=60)
            assert (result.returncode!=0)==fail,(action,result.stderr[-220:])
            if not fail:
                print(result.stdout.strip(),flush=True)
        def target(statement):
            return out(*psql,db,'-c',statement)
        run('preflight')
        run('stage-files')
        run('stage-files')
        run('verify-files')
        saved=filecopy/str(rows[0][5])
        content=saved.read_bytes()
        saved.write_bytes(bytes(len(content)))
        run('verify-files',fail=True)
        run('stage-files',fail=True)
        run('copy-into-empty',fail=True)
        assert saved.read_bytes()==bytes(len(content))
        saved.unlink()
        run('stage-files')
        assert saved.read_bytes()==content
        # A stale shell setting would otherwise send the rehearsal to the
        # inherited IP. Keep the actual address inside the disposable lab.
        conflict = {**env, 'PGHOSTADDR': os.environ['LAB_PG'],
                    'TRANSFER_TARGET_URL': url.replace('@' + os.environ['LAB_PG'] + ':', '@transfer.fixture.invalid:')}
        rejected = sp.run([exe,version,'rehearse'],env=conflict,capture_output=True,text=True,timeout=60)
        assert rejected.returncode != 0 and 'PGHOSTADDR' in rejected.stderr
        assert all(v not in rejected.stderr for v in ('transfer.fixture.invalid',os.environ['LAB_PASSWORD']))
        assert target("SELECT count(*) FROM pg_tables WHERE schemaname='public'") == '0'
        run('rehearse')
        assert target("SELECT to_regclass('public.migration') IS NULL")=='t'
        run('copy-into-empty')
        assert int(target('SELECT last_value FROM labels_id_seq'))>=5000
        assert target("SELECT encode(convert_to(description,'UTF8'),'hex') FROM labels WHERE id=123")=='5c4e0d0a095c2e'
        assert target("SELECT encode(payload,'hex') FROM project_version_objects WHERE id=5000")=='00ff3a0d0a'
        print('Deleted maximum id, binary payload, CRLF, tab and literal null marker preserved.',flush=True)
        before=manifest(db,filecopy)
        run('copy-into-empty',fail=True)
        assert before==manifest(db,filecopy)
        assert target('SELECT count(*) FROM migration')=='169'
        cli_env={'DATABASE_URL':url,'ASTERING_SERVICE_SECRET':os.environ['LAB_SECRET'],
                 'ASTERING_SERVICE_PUBLICURL':'http://127.0.0.1:13456/',
                 'ASTERING_FILES_BASEPATH':str(filecopy)}
        def migrate(action):
            sp.run([candidate_binary(),'migrate',action],env=cli_env,check=True,timeout=40)
        migrate('up')
        with new(db,filecopy) as base:
            check(base,rows)
            more=write(base,'资料包 🌐')
            check(base,[*rows,more])
        migrate('rollback-additions')
        with old(db,filecopy) as base:
            check(base,[*rows,more])
        print(version,'to PostgreSQL, .81 HTTP readback of both write sets passed',flush=True)


if __name__=='__main__':
    os.umask(0o077)
    verify_lab()
    for version in sys.argv[1:] or ['sqlite',*IMAGES]:
        exercise(version,transfer)
