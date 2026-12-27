"""Loopback HTTP UI and wire checks. Upstream is a test-only image service."""
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile
import time
import requests

from postgres_versions import database, baseline
from provider_http import build
from restore import ROOT, verify_lab

CASE = 'drive::unsplash::tests::browser'


def direct(base, project):
    with requests.Session() as s:
        s.trust_env = False
        path = base + '/api/v2/backgrounds/unsplash/'
        url = base + '/api/v2/projects/' + str(project) + '/backgrounds/unsplash'
        def api(method, u, status=200, **args):
            reply = s.request(method, u, timeout=7, allow_redirects=False, **args)
            assert reply.status_code == status, (method, status, reply.status_code)
            return reply
        def login(name):
            r = api('POST', base+'/api/v2/login', json={'username':name, 'password':name})
            s.headers['Authorization'] = 'Bearer ' + r.json()['token']
        api('GET',path+'search',401)
        login('other4321')
        api('PUT',url,403,json={'id':'PX_1'})
        login('survey5678')
        for n in (1, 2):
            response = api('GET',path+'search', params={'q':'山线','page':n})
            assert response.headers['x-astering-has-next'] == ('1' if n == 1 else '0')
            body=response.json()
            assert body['page'] == n and body['total_pages'] == 1 and body['items'][0]['id']=='PX_1'
        for part in ('images/PX_1','images/PX_1/thumb'):
            image = api('GET',path+part)
            assert image.content.startswith(b'\xff\xd8')
            api('GET',path+part,304,headers={'If-None-Match':image.headers['ETag']})
        api('PUT',url,412,json={'id':'PX_1'}, headers={'If-Match':'"stale"'})
        api('PUT',url,json={'id':'PX_1'})
        print('PASS HTTP user boundary, legacy counts, pagination, both images, 304, 412, assignment', flush=True)


def exercise(target):
    folder=Path(os.environ['ASTERING_LAB_DIR']).resolve()
    web=Path(os.environ.get('A3_WEB',ROOT/'web/dist')).resolve(strict=True)
    assert web==ROOT/'web/dist' or web.is_relative_to(folder)
    assert (web/'.vite/manifest.json').is_file()
    with database('18') as (ip,sql), tempfile.TemporaryDirectory() as work:
        files=Path(work)/'files'
        files.mkdir()
        with baseline(ip,files):
            assert sql('SELECT count(*) FROM migration;')=='169'
        sql('CREATE DATABASE identity TEMPLATE synthetic;')
        output=Path(tempfile.mkdtemp(dir=folder,prefix='photos-'))
        print('browser evidence',output.name,flush=True)
        marker=Path(work)/'ready'
        env=dict(LAB_PG=ip,DATABASE_URL=f"postgres://lab:{os.environ['LAB_PASSWORD']}@{ip}:5432/identity",
                 ASTERING_SUPERADMIN_IDS='72', HOME=work,TMPDIR=work,A3_READY=str(marker),A3_WEB=str(web))
        with sp.Popen([target,'--ignored','--exact','--nocapture',CASE],cwd=ROOT/'server', env=env) as proc:
            try:
                for _ in range(260):
                    if proc.poll() is not None:
                        raise AssertionError('test listener exited')
                    if marker.exists() and marker.read_text().endswith('\n'):
                        break
                    time.sleep(.1)
                base,project=marker.read_text().split()
                assert re.fullmatch(r'http://127\.0\.0\.1:[0-9]+',base) and int(project)>0
                direct(base,project)
                e=dict(os.environ,LAB_ORIGIN=base,WALK_OUTPUT=str(output),PROJECT=str(project))
                sp.run(['node','tests/photo-browser.mjs'],cwd=ROOT/'web',env=e,check=True,timeout=104)
            finally:
                marker.unlink(missing_ok=True)
                try:
                    code=proc.wait(timeout=10)
                except sp.TimeoutExpired:
                    proc.kill()
                    raise
        assert code==0


if __name__=='__main__':
    os.umask(0o077)
    verify_lab()
    exercise(build())
