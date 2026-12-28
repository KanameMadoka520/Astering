"""Run media browser flows on an isolated database and a private HTTPS origin."""

import argparse
from contextlib import contextmanager, nullcontext
from hashlib import sha256
import json
import os
from pathlib import Path
import socket
import subprocess
from tempfile import TemporaryDirectory
from time import sleep

import requests

from browser_accounts import proxy
from browser_env import browser_env
from provider_contract import HOST, JPG, settings
from providers.catalogue_peer import serve
from restore import ROOT, candidate_binary, database, dump, restore, verify_lab
from traffic_http import config


@contextmanager
def application(db, files, web, origin, provider_port=None):
    options = settings() if provider_port is not None else {}
    env = config(db, files, **options, WEB_ROOT=str(web), SERVICE_PUBLICURL=origin + '/',
                 SERVICE_IPEXTRACTIONMETHOD='xff', SERVICE_TRUSTEDPROXIES='127.0.0.1/32')
    program = [str(candidate_binary())] if provider_port is None else [str(HOST), str(provider_port)]
    internal = 'http://' + env['ASTERING_SERVICE_INTERFACE']
    print('Rust', sha256(Path(program[0]).read_bytes()).hexdigest(), flush=True)
    with subprocess.Popen(program, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proc:
        try:
            with requests.Session() as client:
                client.trust_env = False
                for _ in range(120):
                    if proc.poll() is not None:
                        raise RuntimeError('Isolated media service exited during startup')
                    try:
                        if client.get(internal + '/health', timeout=1).ok:
                            break
                    except requests.ConnectionError:
                        sleep(.075)
                else:
                    raise TimeoutError('Isolated media service did not start')
            yield internal
        finally:
            proc.terminate()
            proc.wait(timeout=12)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('case', choices=('local', 'editor', 'catalogue', 'pause'))
    parser.add_argument('web', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    web = args.web.resolve(strict=True)
    output = args.output.resolve()
    assert web.is_relative_to(lab) and output.is_relative_to(lab)
    output.mkdir(mode=0o700, exist_ok=False)
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    catalogue = args.case == 'catalogue'
    stand_in = serve(JPG.read_bytes()) if catalogue else nullcontext((None, None))
    with TemporaryDirectory() as work, database('a') as db, stand_in as (peer, provider_port):
        folder = Path(work)
        archived = folder / 'reference.dump'
        restore(db, archived, dump('reference', archived))
        files = folder / 'files'
        files.mkdir()
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
        base = f'https://127.0.0.1:{port}'
        with application(db, files, web, base, provider_port) as internal, proxy(folder, port, internal):
            with requests.Session() as client:
                client.trust_env = False
                assert client.get(base + '/health', verify=str(folder / 'test.pem'), timeout=5).ok
            data = dict(base=base, folder=str(output), password=os.environ['LAB_LOGIN'], case=args.case)
            subprocess.run(['node', 'tests/media-flow-browser.mjs'], cwd=ROOT / 'web',
                           env=browser_env(lab, args.engine), input=json.dumps(data), text=True, timeout=220,
                           check=True)
            if peer:
                seen = set(peer.events)
                assert ('GET', 'api.unsplash.com', 'search/photos') in seen
                assert ('GET', 'api.unsplash.com', 'photos/PX_1/download') in seen
                assert ('GET', 'images.unsplash.com', 'photo-12345') in seen
                assert ('GET', 'views.unsplash.com', 'v') in seen
                print('PASS HTTPS application; Rust catalogue, image, download and view callbacks reached the stand-in')


if __name__ == '__main__':
    main()
