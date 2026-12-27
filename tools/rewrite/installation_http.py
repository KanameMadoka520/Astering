"""Install/upgrade/rollback with isolated .81 worker, built distribution and Rust."""
from hashlib import sha256
import os
from pathlib import Path
import subprocess as sp
import tempfile

import requests
from restore import ROOT, database, verify_lab, new, dump, restore


def main():
    os.umask(0o077)
    verify_lab()
    folder = Path(os.environ['ASTERING_LAB_DIR']).resolve()
    web = Path(os.environ.get('A3_WEB',ROOT/'web/dist')).resolve(strict=True)
    assert web == ROOT/'web/dist' or web.is_relative_to(folder)
    session = requests.Session()
    session.trust_env = False
    old = session.get(os.environ['LAB_OLD'] + '/sw.js',timeout=8,allow_redirects=False)
    assert old.status_code == 200 and b'v2.7.1-aster.81' in old.content
    print('legacy worker', sha256(old.content).hexdigest(), flush=True)
    with tempfile.TemporaryDirectory(dir=folder) as temp, database('a') as db:
        work = Path(temp)
        worker = work/'legacy-sw.js'
        worker.write_bytes(old.content)
        files = work/'files'
        files.mkdir()
        archive = work/'base'
        restore(db, archive, dump('reference', archive))
        with new(db,files,web_root=web) as base:
            home = base.removesuffix('/api')
            def get(path,**headers):
                return session.get(home+path,timeout=8,allow_redirects=False,headers=headers)
            manifest = get('/manifest.webmanifest')
            assert manifest.headers['Content-Type'].split(';')[0] in ('application/manifest+json','application/json')
            data = manifest.json()
            assert data['scope']==data['start_url']==data['id']=='/' and data['display']=='standalone'
            assert len(data['shortcuts'])==5
            for item in data['shortcuts']:
                assert item['url'].startswith('/') and get(item['url']).status_code==200
            assert len(data['icons'])==3
            for icon in data['icons']:
                body=get(icon['src']).content
                assert body.startswith(b'\x89PNG')
                assert 'x'.join(str(int.from_bytes(body[i:i+4],'big')) for i in [16,20])==icon['sizes']
            for path in ['/sw.js','/manifest.webmanifest','/favicon.ico','/images/brand/logo-mono.svg',
                         '/images/icons/apple-touch-icon.png', '/images/icons/favicon-tracking-32x32.png',
                         *[i['src'] for i in data['icons']]]:
                result=get(path)
                assert result.status_code==200 and result.content==(web/path.lstrip('/')).read_bytes(),path
                assert result.headers['Cache-Control']=='no-cache',(path,result.headers['Cache-Control'])
                if path=='/sw.js':
                    assert result.headers['Content-Type'].split(';')[0] in ('application/javascript','text/javascript')
                again=get(path,**{'If-Modified-Since':result.headers['Last-Modified']})
                assert again.status_code==304 and again.headers['Cache-Control']=='no-cache'
            assert get('/images/icons/not-present.png').status_code==404
            for path in ['/api/v2/user','/api/v1/user','/web-version.json']:
                assert 'no-store' in get(path).headers['Cache-Control'],path
            asset=next((web/'assets').glob('*.js'))
            assert 'immutable' in get('/assets/'+asset.name).headers['Cache-Control']
            print('PASS Rust manifest, icons, versions and cache revalidation',flush=True)
            env=dict(os.environ,LAB_ORIGIN=home,A3_SW_OLD=str(worker),A3_WEB=str(web))
            for script in ['installation','installed']:
                sp.run(['node',f'tests/{script}.mjs'],cwd=ROOT/'web',env=env,check=True,timeout=120)


if __name__ == '__main__':
    main()
