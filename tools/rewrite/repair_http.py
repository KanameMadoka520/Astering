"""Repair parity against the .81 binary. Operate only on new disposable databases."""
import os
import subprocess as sp
import tempfile
import time
import secrets
from pathlib import Path
from restore import (verify_lab, database, restore, dump, created, psql, out, lab, compose,
                     ROOT, manifest)

COMMANDS = ['projects','orphan-positions','task-positions','file-mime-types']


def run(db, folder, *args, old=False, fail=False, **extra):
    assert db in created
    if old:
        cmd=[*compose, 'run','--rm','--pull','never','--no-deps','-v',str(folder)+':/files',
             '-e','ASTERING_FILES_BASEPATH=/files','-e','ASTERING_DATABASE_DATABASE='+db,
             'baseline','repair', *args]
        res=sp.run(cmd, capture_output=True, timeout=100)
    else:
        env={"DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
             "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
             "ASTERING_SERVICE_PUBLICURL":"http://127.0.0.1:13456/","ASTERING_FILES_BASEPATH":str(folder)}
        env.update({'ASTERING_'+k:v for k,v in extra.items()})
        res=sp.run([ROOT/'server/target/debug/astering','repair',*args], env=env,capture_output=True,timeout=100)
    assert (res.returncode!=0)==fail,(args,old,res.returncode)
    if not old:
        for secret in ['LAB_LOGIN','LAB_SECRET','LAB_PASSWORD']:
            assert os.environ[secret].encode() not in res.stdout+res.stderr
        if extra.get('REDIS_PASSWORD'):
            assert extra['REDIS_PASSWORD'].encode() not in res.stdout+res.stderr
        assert b'personal-record' not in res.stdout+res.stderr
    return res.stdout


def sql(db,q):
    assert db in created
    return out(*psql,db,'-c',q)


def prepare(db,files):
    files.mkdir()
    os.chown(files,1000,1000)
    # Seed two original images with NULL and empty MIME plus a user-supplied override.
    png=bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415408d763f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082')
    for num in (1,2,3):
        file=files/str(num)
        file.write_bytes(png)
        os.chown(file,1000,1000)
    sql(db,f"""INSERT INTO files(id,name,size,mime,created_by_id) VALUES
        (1,'personal-record', {len(png)},NULL,1),(2,'personal-record',{len(png)},'',1),
        (3,'personal-record',{len(png)},'custom/private',1);
        UPDATE projects SET parent_project_id=9999999 WHERE id=9;
        UPDATE projects SET parent_project_id=9 WHERE id=10;
        DELETE FROM project_ancestors WHERE project_id=9;
        INSERT INTO project_ancestors(project_id,ancestor_id,depth) VALUES(999999,10,1);
        INSERT INTO task_positions(task_id,project_view_id,position)
          SELECT min(task_id),9999999,100 FROM task_positions;
        INSERT INTO task_positions(task_id,project_view_id,position) VALUES(9999999,64,1000);
        WITH r AS (SELECT task_id,project_view_id,row_number() OVER(PARTITION BY project_view_id ORDER BY position,task_id) AS n
         FROM task_positions WHERE project_view_id IN (64,68) AND task_id<>9999999)
        UPDATE task_positions p SET position=CASE WHEN r.project_view_id=64 THEN
          CASE WHEN r.n IN(2,3) THEN 20 ELSE r.n*10 END
          ELSE (CASE WHEN r.n IN(3,4) THEN 3 ELSE r.n END)::float8*0.0001 END
          FROM r WHERE p.task_id=r.task_id AND p.project_view_id=r.project_view_id;""")


def previews(db,folder):
    image='redis:7.4.12-alpine'
    password=secrets.token_hex(24)
    config=folder/'redis.conf'
    config.write_text('save ""\nappendonly no\nrequirepass '+password+'\n')
    # Only the disposable container can see this bind mount. The enclosing
    # temporary directory is 0700 and the file is unlinked after shutdown.
    config.chmod(0o444)
    container=out('docker','run','--pull','never','--rm','-d','--network',lab['NETWORK'],
                  '--memory=96m','--tmpfs','/data:size=16m','--user','redis',
                  '-v',str(config)+':/redis.conf:ro',image,'redis-server','/redis.conf')
    try:
        conn={'KEYVALUE_TYPE':'redis','REDIS_ENABLED':'true','REDIS_DB':'4','REDIS_PASSWORD':password,
              'REDIS_HOST':lab['address'](container)+':6379'}
        def redis(n,*args):
            return sp.check_output(['docker','exec','-e','REDISCLI_AUTH',container,'redis-cli','-n',str(n),*args],
                                   env={**os.environ,'REDISCLI_AUTH':password},text=True).strip()
        for _ in range(50):
            try:
                if redis(4,'ping')=='PONG':
                    break
            except sp.CalledProcessError:
                pass
            time.sleep(.1)
        prefix='task_attachment_preview_'
        redis(0,'set',prefix+'1','keep')
        redis(4,'mset','task_attachment_preview','keep','other_'+prefix+'1','keep','files:1','keep')
        redis(4,'mset',*[s for i in range(351) for s in (prefix+str(i),'cache')])
        run(db,folder,'attachment-previews',fail=True,**{**conn,'REDIS_ENABLED':'false'})
        run(db,folder,'attachment-previews',fail=True,**{**conn,'REDIS_PASSWORD':'incorrect'})
        run(db,folder,'attachment-previews','--dry-run',**conn)
        assert redis(4,'dbsize')=='354'
        assert b'unlinked=351' in run(db,folder,'attachment-previews',**conn)
        assert b'unlinked=0' in run(db,folder,'attachment-previews',**conn)
        assert redis(4,'dbsize')=='3' and redis(0,'get',prefix+'1')=='keep'
        print('PASS Redis SCAN, multi-page UNLINK, other DB and foreign keys intact')
    finally:
        sp.run(['docker','stop','-t','5',container],stdout=sp.DEVNULL,check=True)
        config.unlink()


def exercise():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as tmp,database('a') as a,database('b') as b:
        root=Path(tmp)
        fa,fb=root/'a',root/'b'
        src=root/'source'
        sha=dump('reference',src)
        for db,folder in [(a,fa),(b,fb)]:
            restore(db,src,sha)
            prepare(db,folder)
        before=manifest(b,fb)
        for command in COMMANDS:
            run(b,fb,command,'--dry-run')
        run(b,fb,'unknown',fail=True)
        run(b,fb,'projects','--confirm',fail=True)
        assert manifest(b,fb)==before
        print('PASS all four read-only previews and invalid options')
        for command in COMMANDS:
            run(a,fa,command,old=True)
            run(b,fb,command)
            print('PASS both binaries ran',command,flush=True)
        assert sql(b,'SELECT count(*) FROM task_positions WHERE project_view_id=9999999 OR task_id=9999999')=='0'
        assert sql(b,'SELECT count(*) FROM (SELECT FROM task_positions WHERE project_view_id IN (64,68) GROUP BY project_view_id, position HAVING count(*)>1) p')=='0'
        assert sql(b,'SELECT depth FROM project_ancestors WHERE ancestor_id=9 AND project_id=10')=='1'
        assert sql(b,'SELECT parent_project_id IS NULL FROM projects WHERE id=9')=='t'
        assert sql(b,'SELECT mime FROM files ORDER BY id').splitlines()==['image/png','image/png','custom/private']
        after=manifest(b,fb)
        expected=manifest(a,fa)
        # XORM stamps only the orphan it promoted. Compare that timestamp
        # against each DB clock, and all other fields and rows byte-for-byte.
        import json
        q="SELECT json_agg(row_to_json(p) ORDER BY id) FROM projects p"
        left,right=[json.loads(sql(db,q)) for db in (a,b)]
        for db,rows in [(a,left),(b,right)]:
            assert sql(db,"SELECT abs(extract(epoch FROM (updated-(now() AT TIME ZONE 'UTC'))))<120 FROM projects WHERE id=9")=='t'
            next(p for p in rows if p['id']==9).pop('updated')
        assert left==right
        assert after[0]==expected[0] and after[2]==expected[2]
        assert {k for k in after[1] if after[1][k]!=expected[1].get(k)} <= {'projects'}
        for command in COMMANDS:
            run(b,fb,command)
        assert manifest(b,fb)==after
        print('PASS all tables, sequences and file bytes match .81, rerun identical',flush=True)
        sql(b,"UPDATE projects SET parent_project_id=10 WHERE id=9; UPDATE files SET mime=NULL WHERE id IN (1,2)")
        (fb/'2').unlink()
        (fb/'2').symlink_to('1')
        run(b,fb,'file-mime-types',fail=True)
        run(b,fb,'projects',fail=True)
        assert sql(b,'SELECT count(*) FROM files WHERE mime IS NULL')=='2'
        assert sql(b,'SELECT parent_project_id FROM projects WHERE id=9')=='10'
        print('PASS cycles and symbolic links refused, no partial repairs')
        previews(b,fb)


if __name__=='__main__':
    exercise()
