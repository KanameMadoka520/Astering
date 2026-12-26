"""Generate disposable .81 databases from the actual application on each engine."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess as sp
import sys
import tempfile
import time

from restore import ROOT, verify_lab, lab, out, write, check, compose

IMAGES = {'mysql':'mysql:8.0.44','mariadb':'mariadb:10.2.44'}
SCHEMA = ROOT/'server/migrations/base/columns.txt'


@contextmanager
def engine(version,work):
    if version=='sqlite':
        db=work/'fixture.sqlite'
        def sql(statement):
            with sqlite3.connect('file:'+str(db)+'?mode=ro',uri=True) as conn:
                return [tuple(map(str,row)) for row in conn.execute(statement)]
        yield ['ASTERING_DATABASE_TYPE=sqlite','ASTERING_DATABASE_PATH=/source/fixture.sqlite'],sql,db
        return
    env=dict(os.environ, MYSQL_PASSWORD=os.environ['LAB_PASSWORD'],MYSQL_ROOT_PASSWORD=secrets.token_urlsafe(27))
    args=['docker','run','--rm','--pull','never','-d','--network',lab['NETWORK'],
          '--memory','850m','--cpus','1.25','--tmpfs','/var/lib/mysql:size=440m',
          '-e','MYSQL_PASSWORD','-e','MYSQL_ROOT_PASSWORD','-e','MYSQL_USER=lab',
          '-e','MYSQL_DATABASE=synthetic',IMAGES[version],'--character-set-server=utf8mb4',
          '--collation-server=utf8mb4_unicode_ci','--max-connections=30','--innodb-buffer-pool-size=64M']
    container=sp.check_output(args,env=env,text=True).strip()
    try:
        def sql(statement):
            command=['docker','exec','-i','-e','MYSQL_PWD',container,'mysql','-N','-B',
                     '-h','127.0.0.1','-u','lab','synthetic']
            result=sp.check_output(command,text=True,input=statement+';\n',stderr=sp.DEVNULL,
                     env=dict(os.environ,MYSQL_PWD=env['MYSQL_PASSWORD']),timeout=10)
            return [tuple(line.split('\t')) for line in result.splitlines()]
        for _ in range(150):
            try:
                print(version,sql('SELECT VERSION()')[0][0],flush=True)
                break
            except sp.CalledProcessError:
                time.sleep(.4)
        else:
            raise TimeoutError('Database did not become ready')
        ip=lab['address'](container)
        yield ['ASTERING_DATABASE_TYPE=mysql','ASTERING_DATABASE_DATABASE=synthetic',
               'ASTERING_DATABASE_HOST='+ip+':3306'],sql,ip
    finally:
        if sp.run(['docker','inspect',container],stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode==0:
            sp.run(['docker','stop','-t','10',container],check=True,stdout=sp.DEVNULL)


@contextmanager
def original(options,work):
    for path in (work,*work.rglob('*')):
        os.chown(path,1000,1000)
    args=[*compose,'run','--rm','--pull','never','--no-deps','-d','-v',str(work)+':/source',
          '-e','ASTERING_FILES_BASEPATH=/source/files']
    for option in options:
        args.extend(('-e',option))
    container=out(*args,'baseline')
    try:
        base=f'http://{lab["address"](container)}:3456/api'
        for _ in range(6):
            try:
                lab['wait_for_service'](base)
                break
            except RuntimeError:
                if sp.run(['docker','inspect',container],stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode:
                    raise
        else:
            raise TimeoutError('Original did not become ready')
        yield base
    finally:
        if sp.run(['docker','inspect',container],stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode==0:
            sp.run(['docker','stop','-t','8',container],check=True,stdout=sp.DEVNULL)


def audit(engine,sql):
    expected={tuple(row.split('|')[:2]) for row in SCHEMA.read_text().splitlines()}
    if engine=='sqlite':
        rows=sql("select m.name,p.name,p.type from sqlite_master m join pragma_table_info(m.name) p where m.type='table' and m.name not like 'sqlite_%'")
    else:
        rows=sql("select table_name,column_name,column_type from information_schema.columns where table_schema=database()")
    actual={(table,col) for table,col,_ in rows}
    assert all(re.fullmatch('[a-zA-Z0-9_]+',key) for item in actual for key in item)
    print(engine,len(actual),'columns',sql('SELECT count(*) FROM migration')[0][0],'migrations',
          'missing', sorted(expected-actual)[:12],'extra',sorted(actual-expected)[:12],flush=True)
    types={}
    for table,col,kind in rows:
        types.setdefault(kind,[]).append(table+'.'+col)
    print('types',[(kind,len(keys)) for kind,keys in sorted(types.items()) if not re.match('varchar',kind,re.I)],flush=True)


def exercise(version,target=None):
    with tempfile.TemporaryDirectory() as temp:
        work=Path(temp)
        (work/'files').mkdir()
        with engine(version,work) as (options,sql,addr):
            with original(options,work) as base:
                for user in ['mapper','visitor']:
                    lab['call'](base,'/v2/register',data=dict(username=user,
                        email=user+'@example.test',password=os.environ['LAB_LOGIN']),code=201)
                data=[write(base,'北站 🌏')]
                check(base,data)
            audit(version,sql)
            if target:
                # The stopped fixtures intentionally include a deleted maximum
                # key, a real blob containing NUL, and COPY metacharacters.
                commands=[
                    "INSERT INTO labels(id,title,description,created_by_id,created,updated) VALUES(5000,'deleted',NULL,1,'2024-02-29 03:04:05','2024-02-29 03:04:05')",
                    "DELETE FROM labels WHERE id=5000",
                    "INSERT INTO project_version_objects(id,project_id,hash,encoding,content_bytes,payload) VALUES(5000,1,'fixture','test',5,X'00FF3A0D0A')",
                ]
                if version=='sqlite':
                    with sqlite3.connect(addr) as db:
                        for cmd in commands:
                            db.execute(cmd)
                        db.execute("INSERT INTO labels(id,title,description,created_by_id,created,updated) VALUES(123,'edge',?,1,'2024-02-29 03:04:05','2024-02-29 03:04:05')",('\\N\r\n\t\\.',))
                else:
                    for cmd in commands:
                        sql(cmd)
                    sql("INSERT INTO labels(id,title,description,created_by_id,created,updated) VALUES(123,'edge',X'5C4E0D0A095C2E',1,'2024-02-29 03:04:05','2024-02-29 03:04:05')")
                target(version,addr,work/'files',data,sql)
            with original(options,work) as base:
                check(base,data)
            print(version,'original service and readback passed',flush=True)


if __name__=='__main__':
    os.umask(0o077)
    verify_lab()
    for version in sys.argv[1:] or ['sqlite',*IMAGES]:
        exercise(version)
