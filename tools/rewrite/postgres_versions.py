"""Fresh databases with internal networking, tmpfs and no production environment."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import socket
import subprocess as sp
import sys
import tempfile
import time
from uuid import uuid4

from restore import ROOT, verify_lab, lab, out, write, check, compose, session

IMAGES = {major:'postgres:'+version+'-alpine' for major, version in (
    ('9.5','9.5.25'), ('9.6','9.6.24'), ('10','10.23'), ('11','11.22'), ('12','12.22'),
    ('13','13.23'), ('14','14.20'), ('15','15.20'), ('16','16.11'), ('17','17.7'), ('18','18.7'))}
BINARY = ROOT/'server/target'/os.environ.get('ASTERING_TEST_PROFILE','debug')/'astering'


@contextmanager
def database(version, *, statistics=False):
    name='astering-pg-test-'+uuid4().hex[:12]
    env=dict(os.environ,POSTGRES_PASSWORD=os.environ['LAB_PASSWORD'])
    mount='/var/lib/postgresql' if version=='18' else '/var/lib/postgresql/data'
    image=IMAGES[version]
    args=['docker','run','--rm','--pull','never','-d','--name',name,'--network',lab['NETWORK'],
          '--memory','480m','--cpus','1.25','--tmpfs',mount+':size=280m',
          '-e','POSTGRES_PASSWORD','-e','POSTGRES_USER=lab','-e','POSTGRES_DB=synthetic',image]
    if statistics:
        assert version=='18'
        args.extend(['-c','shared_preload_libraries=pg_stat_statements'])
    container=sp.check_output(args,env=env,text=True).strip()
    try:
        psql=['docker','exec','-i',container,'psql','-U','lab','-v','ON_ERROR_STOP=1','-XqAt','synthetic']
        for _ in range(100):
            if sp.run(['docker','exec',container,'pg_isready','-h','127.0.0.1','-U','lab','-d','synthetic'],
                      stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode==0:
                break
            time.sleep(.25)
        else:
            raise TimeoutError('Database did not become ready')
        def sql(statement):
            return sp.check_output(psql,input=statement,text=True,timeout=25).strip()
        actual=sql('SHOW server_version;')
        print('PostgreSQL',actual,flush=True)
        assert actual.startswith(version+'.')
        yield lab['address'](container),sql
    finally:
        sp.run(['docker','stop','-t','5',container],check=True,stdout=sp.DEVNULL)


@contextmanager
def baseline(ip,files):
    for path in (files,*files.rglob('*')):
        os.chown(path,1000,1000)
    args=[*compose,'run','--rm','--pull','never','--no-deps','-d',
          '-v',str(files)+':/rehearsal','-e','ASTERING_FILES_BASEPATH=/rehearsal',
          '-e','ASTERING_DATABASE_HOST='+ip,'-e','ASTERING_DATABASE_DATABASE=synthetic','baseline']
    container=out(*args)
    try:
        base=f'http://{lab["address"](container)}:3456/api'
        lab['wait_for_service'](base)
        yield base
    finally:
        sp.run(['docker','stop','-t','8',container],check=True,stdout=sp.DEVNULL)


@contextmanager
def candidate(env):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        listen=f'127.0.0.1:{sock.getsockname()[1]}'
    proc=sp.Popen([BINARY],env=dict(env,ASTERING_SERVICE_INTERFACE=listen),stdout=sp.DEVNULL)
    try:
        base='http://'+listen+'/api'
        lab['wait_for_service'](base)
        assert proc.poll() is None
        yield base
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def project_operations(base, sql):
    """Exercise CTEs used only on secondary paths, including pre-12 servers."""
    own = session(base, 'mapper')
    visitor = session(base, 'visitor')
    project = own('/projects', body={'title': '沿线观测'}, code=201).json()
    pid = project['id']
    path = f'/projects/{pid}'
    first = own(path + '/tasks', body={'title': '观测站'}, code=201).json()
    task = first['id']
    own(path + '/users', body={'username': 'visitor', 'permission': 0}, code=201)
    assert visitor(path).json()['id'] == pid
    assert any(u['username'] == 'visitor' for u in own(path + '/users').json()['items'])
    own(path + '/completion', body={'completed': True}, code=201)
    history = f"/projects/history?project={pid}&year={project['created'][:4]}"
    assert own(history).json()['milestones'] == 1
    own(path + '/completion', body={'completed': False}, code=201)
    own(path + '/users/visitor', method='DELETE', code=204)
    visitor(path, code=403)
    print('PASS project history and permission removal', flush=True)

    version = own(path + '/versions', body={'name': '基准', 'request_id': uuid4().hex}).json()
    second = own(path + '/tasks', body={'title': '观测塔'}, code=201).json()
    preview = own(f"{path}/versions/{version['id']}/preview").json()
    assert preview['current_hash'] and preview['plan_hash']
    print('PASS saved project and preview after task creation', flush=True)

    copied = own(path + '/duplicate', body={}, code=201).json()['duplicated_project']
    tasks = own(f"/projects/{copied['id']}/tasks").json()['items']
    assert {t['title'] for t in tasks} == {first['title'], second['title']}
    records = f"project_id IN ({int(pid)}, {int(copied['id'])}) AND deleted_at IS NULL"
    assert sql(f"SELECT count(DISTINCT NULLIF(uid, '')) FROM tasks WHERE {records};") == '4'
    print('PASS isolated project graph and new task UIDs', flush=True)

    saved = own('/filters', code=201, body={
        'title': '沿线', 'filters': {'filter': f'project = {pid}'},
    }).json()
    collection = f"/projects/{-saved['id'] - 1}"
    view = next(v for v in own(collection).json()['views'] if v['view_kind'] == 'kanban')
    lanes = f"{collection}/views/{view['id']}/buckets/tasks"
    for done in (None, True, False):
        if done is not None:
            response = own(f'/tasks/{task}', method='PATCH', body=[
                {'op': 'replace', 'path': '/done', 'value': done}
            ], **{'Content-Type': 'application/json-patch+json'})
            assert response.json()['done'] is done
        board = own(lanes).json()['items']
        expected = view['done_bucket_id' if done else 'default_bucket_id']
        assert [b['id'] for b in board for t in b.get('tasks') or [] if t['id'] == task] == [expected]
    print('PASS private board membership, completion and reopen', flush=True)
    assert own(f"/filters/{saved['id']}").json()['title'] == saved['title']
    assert any(p['id'] == pid for p in own('/projects').json()['items'])
    shared = own(path + '/shares', body={'name': '只读链接', 'permission': 0}, code=201).json()
    assert any(s['id'] == shared['id'] for s in own(path + '/shares').json()['items'])
    team = own('/teams', body={'name': '巡检队'}, code=201).json()
    assert own(f"/teams/{team['id']}").json()['name'] == team['name']
    assert any(t['id'] == team['id'] for t in own('/teams').json()['items'])
    print('PASS filter lookup, project catalogue, team and sharing', flush=True)

    space = own('/compass/spaces', body={'title': '沿线笔记'}, code=201).json()['id']
    entry = own(f'/compass/spaces/{space}/entries', code=201, body={
        'title': '站区', 'kind': 'note', 'category': '巡检', 'quote': '沿线',
        'content': '<p>观测塔</p>', 'tags': [], 'pinned': False,
    }).json()
    assert own(f"/compass/entries/{entry['id']}").json()['quote'] == '沿线'
    print('PASS Compass note and quote', flush=True)


def run(version):
    with database(version) as (ip,sql), tempfile.TemporaryDirectory() as work:
        files=Path(work)/'files'
        files.mkdir()
        env={'DATABASE_URL':f"postgres://lab:{os.environ['LAB_PASSWORD']}@{ip}:5432/synthetic",
             'ASTERING_SERVICE_SECRET':os.environ['LAB_SECRET'],
             'ASTERING_SERVICE_PUBLICURL':'http://127.0.0.1:13456/',
             'ASTERING_FILES_BASEPATH':str(files)}
        def cli(*args,password=None,fail=False):
            result=sp.run([BINARY,*args],env=env,input=password,text=True,capture_output=True,timeout=40)
            assert (result.returncode!=0)==fail,(args[:2],result.returncode,
                result.stdout[-280:] if not password else '')
            return result.stdout
        def audit():
            data=json.loads(cli('migrate','audit'))
            assert data['clean'] and data['sequences']==52 and len(data['rows'])==68
            return {k:v for k,v in data.items() if k!='applied'}
        cli('migrate','status')
        if version in ('9.5','9.6','10'):
            cli('migrate','init',fail=True)
            assert sql("SELECT to_regclass('public.migration') IS NULL;")=='t'
            sql("CREATE SCHEMA astering_crypto; CREATE EXTENSION pgcrypto WITH SCHEMA astering_crypto;")
        cli('migrate','init')
        cli('migrate','up')
        cli('migrate','rollback-additions')
        for user in ['mapper','visitor']:
            cli('user','create','-u',user,'-e',user+'@example.test','--password-stdin',
                password=os.environ['LAB_LOGIN']+'\n')
        rows=[]
        with baseline(ip,files) as base:
            rows.append(write(base,'北站'))
        origin=audit()
        cli('migrate','up')
        cli('migrate','status')
        assert origin==audit()
        with candidate(env) as base:
            check(base,rows)
            rows.append(write(base,'南站'))
            check(base,rows)
            # Attachments pause capture for clock-only updates. Label changes
            # advance the task clock with capture, then pause for the project.
            # Exercise both paths, including PostgreSQL 9.5 without missing_ok.
            own=session(base,'mapper')
            task=rows[-1][2]
            label=own('/labels',body={'title':'联调'},code=201).json()['id']
            own(f'/tasks/{task}/labels',body={'label_id':label},code=201)
            assert [v['id'] for v in own(f'/tasks/{task}').json()['labels']]==[label]
            project_operations(base, sql)
        assert sql('SELECT count(*) FROM migration;')=='169'
        written=audit()
        cli('migrate','rollback-additions')
        assert written==audit()
        with baseline(ip,files) as base:
            check(base,rows)
            restored=session(base,'mapper')(f'/tasks/{task}').json()
            assert [v['id'] for v in restored['labels']]==[label]
        print(version,'init, migrate, read/write, rollback, .81 reread passed',flush=True)


if __name__=='__main__':
    os.umask(0o077)
    verify_lab()
    for version in sys.argv[1:] or IMAGES:
        run(version)
