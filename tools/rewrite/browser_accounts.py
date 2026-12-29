"""Real HTTPS multi-tab account switching, independent nginx and throwaway data."""
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlparse

from browser_env import browser_env
from restore import ROOT, database, verify_lab, out, psql, dump, restore
from traffic_http import candidate


@contextmanager
def proxy(folder, port, upstream, *, refresh_port=None, note_read_fault=False):
    binary = shutil.which('nginx')
    assert binary and urlparse(upstream).hostname == '127.0.0.1'
    delayed = ''
    if refresh_port is not None:
        assert isinstance(refresh_port, int) and 1024 <= refresh_port <= 65535
        delayed = """
                location = /api/v2/user/token/refresh {
                    proxy_set_header Host $http_host;
                    proxy_set_header X-Forwarded-Proto https;
                    proxy_set_header X-Forwarded-For 192.0.2.27;
                    proxy_http_version 1.1;
                    proxy_pass http://127.0.0.1:%d;
                }
        """ % refresh_port
    fault_map = r"""
            map "$request_method:$uri:$http_x_astering_lab_fault" $fail_note_read {
                default 0;
                ~^GET:/api/v2/notes/[1-9][0-9]*:once$ 1;
            }
        """ if note_read_fault else ''
    fault_response = 'if ($fail_note_read) { return 503; }' if note_read_fault else ''
    sp.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout','test.key',
            '-out','test.pem','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],
           cwd=folder,check=True,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    # Private prefix, private pid, foreground single process, no system service hooks.
    (folder/'test.conf').write_text("""
        daemon off;
        master_process off;
        error_log stderr emerg;
        pid test.pid;
        events { worker_connections 512; }
        http {
            access_log off;
            client_body_temp_path body;
            proxy_temp_path proxy;
            fastcgi_temp_path fcgi;
            uwsgi_temp_path uwsgi;
            scgi_temp_path scgi;
            map $http_upgrade $connection_upgrade { default upgrade; '' ''; }
            FAULT_MAP
            server {
                listen 127.0.0.1:PORT ssl;
                ssl_certificate test.pem;
                ssl_certificate_key test.key;
                DELAY
                FAULT_RESPONSE
                location / {
                    proxy_set_header Host $http_host;
                    proxy_set_header X-Forwarded-Proto https;
                    proxy_set_header X-Forwarded-For 192.0.2.27;
                    proxy_http_version 1.1;
                    proxy_set_header Upgrade $http_upgrade;
                    proxy_set_header Connection $connection_upgrade;
                    proxy_buffering off;
                    proxy_pass UPSTREAM;
                }
            }
        }
        """.replace('PORT',str(port)).replace('UPSTREAM',upstream).replace('DELAY',delayed)
            .replace('FAULT_MAP',fault_map).replace('FAULT_RESPONSE',fault_response))
    proc = sp.Popen([binary,'-p',str(folder)+'/', '-e','stderr','-c','test.conf'],
                    cwd=folder,env={'PATH':os.environ['PATH']})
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
        yield
    finally:
        proc.terminate()
        proc.wait(timeout=8)


def main():
    os.umask(0o077)
    verify_lab()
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
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        home='https://127.0.0.1:'+str(port)
        with candidate(db,store,SERVICE_PUBLICURL=home+'/', WEB_ROOT=str(web),
                       SERVICE_IPEXTRACTIONMETHOD='xff',SERVICE_TRUSTEDPROXIES='127.0.0.1/32') as base:
            with proxy(work,port,base):
                env=browser_env(folder, os.environ.get("ENGINE","chromium"))
                env.update(LAB_ORIGIN=home,LAB_LOGIN=os.environ["LAB_LOGIN"])
                for key in ("WIDTH","NO_CHANNEL","NO_SIGNAL_ANY","PROFILE_ON_EXIT"):
                    if key in os.environ:
                        env[key]=os.environ[key]
                sp.run(['node','tests/secure-accounts.mjs'],cwd=ROOT/'web',env=env,check=True,timeout=140)
        # One other device was left logged in intentionally.
        count=out(*psql,db,'-c',"SELECT count(*) FROM sessions WHERE ip_address='192.0.2.27'")
        assert count=='1',count
        print('PASS nginx TLS, trusted peer and one independent session',flush=True)


if __name__=='__main__':
    main()
