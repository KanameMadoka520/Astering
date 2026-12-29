"""A .81 browser and a new browser keep working after the other server takes over."""
from contextlib import contextmanager
import os
from pathlib import Path
import selectors
import shutil
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time
import requests

from restore import ROOT, database, verify_lab, out, psql, dump, restore, new, old
from browser_env import browser_env
from bridge_assets import DICTIONARY, EMOJIS, build, old_endpoint, verify

HOME='http://127.0.0.1:13456'


@contextmanager
def serve(folder,upstream,port=13456):
    binary=shutil.which('nginx')
    assert binary and upstream.endswith('/api')
    locations=(Path(__file__).parent/'bridge_locations.conf').read_text()
    edge=port==13456
    unavailable=(Path(__file__).parent/'bridge_unavailable.conf').read_text()
    if not edge:
        locations=unavailable=''
        folder=folder/'origin'
        folder.mkdir(exist_ok=True)
    (folder/'test.conf').write_text("""
        daemon off;
        master_process off;
        error_log stderr emerg;
        pid test.pid;
        events { worker_connections 512; }
        http {
            access_log off;
            gzip on;
            gzip_types application/json;
            gzip_vary on;
            client_body_temp_path body;
            proxy_temp_path proxy;
            fastcgi_temp_path fcgi;
            uwsgi_temp_path uwsgi;
            scgi_temp_path scgi;
            map $http_upgrade $connection_upgrade { default upgrade; '' ''; }
            server {
                listen 127.0.0.1:PORT;
                BRIDGE
                location / {
                    ERRORS
                    proxy_set_header Host $http_host;
                    proxy_http_version 1.1;
                    proxy_set_header Upgrade $http_upgrade;
                    proxy_set_header Connection $connection_upgrade;
                    proxy_buffering off;
                    proxy_pass UPSTREAM;
                }
            }
        }
        """.replace('PORT',str(port)).replace('ERRORS',unavailable).replace('BRIDGE',locations.replace('/srv/astering-bridge','./')).replace('UPSTREAM',upstream[:-4]))
    proc=sp.Popen([binary,'-p',str(folder)+'/', '-e','stderr','-c','test.conf'],cwd=folder,
                  env={'PATH':os.environ['PATH']})
    try:
        for i in range(60):
            assert proc.poll() is None
            try:
                with socket.create_connection(('127.0.0.1',port),timeout=.1):
                    break
            except OSError:
                time.sleep(.1)
        else:
            raise TimeoutError('no proxy listener')
        if not edge:
            yield
            return
        with requests.Session() as s:
            s.trust_env=False
            for path,mime in [('assets/zh-tw-Dlbo3wdQ.js','text/javascript'),('fonts/NotoSansSC.ttf','font/ttf')]:
                response=s.get(HOME+'/'+path,timeout=10)
                assert response.status_code==200 and response.headers['Content-Type'].split(';')[0]==mime
                assert response.content==(folder/path).read_bytes()
            assert s.get(HOME+'/assets/missing.js',timeout=6).status_code==404
            catalogues = 0
            for file in sorted((folder/'assets').glob('*.json')):
                path='assets/'+file.name
                assert EMOJIS.fullmatch(path) or DICTIONARY.fullmatch(path),path
                catalogues += int(bool(DICTIONARY.fullmatch(path)))
                data=file.read_bytes()
                for accept,encoding in [('identity',None),('gzip, br','gzip')]:
                    response=s.get(HOME+'/'+path,timeout=10,headers={'Accept-Encoding':accept})
                    assert response.status_code==200 and response.headers['Content-Type'].split(';')[0]=='application/json',path
                    assert response.headers.get('Content-Encoding')==encoding and response.content==data,path
                    assert response.headers.get('X-Content-Type-Options')=='nosniff',path
                    assert 'Accept-Encoding' in response.headers.get('Vary',''),path
                    assert 'immutable' in response.headers.get('Cache-Control', ''),path
            print('PASS public JSON MIME, identity/gzip and exact bytes; language packs', catalogues, flush=True)
            assert s.get(HOME+'/assets/emojis-missing0.json',timeout=6).status_code==404
            assert s.get(HOME+'/assets/ar-SA-missing0.json',timeout=6).status_code==404
        yield
    finally:
        proc.terminate()
        proc.wait(timeout=8)


def cycle(client,phase):
    client.stdin.write((phase+'\n').encode())
    client.stdin.flush()
    with selectors.DefaultSelector() as selector:
        selector.register(client.stdout,selectors.EVENT_READ)
        assert selector.select(70),'browser did not respond'
    assert client.stdout.readline().strip()==b'ok',phase
    print('PASS',phase,flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with socket.socket() as test:
        assert test.connect_ex(('127.0.0.1',13456))!=0
    folder=Path(os.environ['ASTERING_LAB_DIR']).resolve()
    web=Path(os.environ.get('A3_WEB',ROOT/'web/dist')).resolve(strict=True)
    assert web==ROOT/'web/dist' or web.is_relative_to(folder)
    assert (web/'.vite/manifest.json').is_file()
    with TemporaryDirectory(dir=folder) as temp, database('a') as db:
        work=Path(temp)
        store=work/'files'
        store.mkdir()
        archive=work/'base'
        restore(db,archive,dump('reference',archive))
        assets=build(work,web,old_endpoint())
        assert verify(work)==set(assets)
        env=browser_env(folder, os.environ.get('ENGINE','chromium'))
        sign_out=os.environ.get('SIGN_OUT','candidate')
        assert sign_out in {'legacy','candidate'}
        worker=os.environ.get('CUTOVER_WORKER','allow')
        assert worker in {'allow','block'}
        env.update(LAB_ORIGIN=HOME,LAB_LOGIN=os.environ['LAB_LOGIN'],SIGN_OUT=sign_out,CUTOVER_WORKER=worker)
        client=sp.Popen(['node','tests/cutover.mjs'],stdin=sp.PIPE,stdout=sp.PIPE,cwd=ROOT/'web',env=env)
        try:
            # Keep the outer nginx process, browser tabs and asset paths
            # alive during the two bounded service interruptions.
            with socket.socket() as test:
                test.bind(('127.0.0.1',0))
                port=test.getsockname()[1]
            assert port != 13456
            with serve(work,f'http://127.0.0.1:{port}/api'):
                with old(db,store) as base, serve(work,base,port):
                    cycle(client,'open-81')
                cycle(client,'maintenance-1')
                with new(db,store,web_root=web) as base, serve(work,base,port):
                    cycle(client,'move-3')
                cycle(client,'maintenance-2')
                with old(db,store) as base, serve(work,base,port):
                    cycle(client,'back-81')
            assert client.wait(timeout=15)==0
        finally:
            if client.poll() is None:
                client.terminate()
                client.wait(timeout=15)
        assert out(*psql,db,'-c',"""select count(*)=2 and count(distinct t.title)=2
            from tasks t join task_buckets b on t.id=b.task_id
            where t.title in ('A3 old tab on Rust','A3 new tab on Go')
              and t.project_id=9 and b.project_view_id=64 and b.bucket_id=46""")=='t'
        print('PASS preserved both distinct writes in expected lane across two shutdowns',flush=True)


if __name__=='__main__':
    main()
