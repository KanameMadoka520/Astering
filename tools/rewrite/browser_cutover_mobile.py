"""Exercise live touch-browser work through an isolated .81 → 3.0 → .81 switch."""

import argparse
from contextlib import closing, contextmanager, nullcontext
import os
from pathlib import Path
import re
import socket
import subprocess as sp
from tempfile import TemporaryDirectory

import requests

from bridge_assets import build, old_endpoint, verify
from browser_cutover import HOME, cycle, serve
from browser_cutover_voice import recorder, voice_switch
from browser_env import browser_env
from restore import ROOT, database, dump, new, old, restore, verify_lab
from traffic_http import candidate, sql


def check_current_assets(work, web):
    with requests.Session() as session:
        session.trust_env = False
        for path in work.glob('assets/NotoSansSC-*.ttf'):
            response = session.get(f'{HOME}/assets/{path.name}', timeout=10)
            assert response.status_code == 200 and response.headers['Content-Type'] == 'font/ttf'
            assert 'immutable' in response.headers['Cache-Control']
            assert response.headers['X-Content-Type-Options'] == 'nosniff'
            assert response.content == path.read_bytes()
            print('PASS immutable PDF font MIME and exact bytes', flush=True)
        encodings = sorted(p.name for p in (web / 'assets').iterdir() if re.search(r'\.(?:js|css)\.(?:br|gz)$', p.name))
        for name in encodings:
            assert not (work / 'assets' / name).exists()
            assert session.get(f'{HOME}/assets/{name}', timeout=10).status_code == 404
        if encodings:
            print('PASS', len(encodings), 'encoded asset paths excluded from the bridge', flush=True)


@contextmanager
def cutover_candidate(db, store, web, scenario):
    if scenario == 'session':
        # Sign ordinary short-lived access credentials with the real service.
        with candidate(db, store, WEB_ROOT=str(web), SERVICE_JWTTTLSHORT='16') as base:
            yield base + '/api'
    else:
        with new(db, store, web_root=web) as base:
            yield base


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('web', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--engine', choices=('chromium', 'webkit'), default='chromium')
    parser.add_argument('--scenario', choices=('draft', 'upload', 'session', 'upload-incomplete', 'voice'), default='draft')
    args = parser.parse_args()
    if args.scenario in {'upload-incomplete', 'voice'} and args.engine != 'chromium':
        parser.error(f'{args.scenario} runs on the isolated Chromium build')
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    web = args.web.resolve(strict=True)
    output = args.out.resolve()
    assert web.is_relative_to(lab) and output.is_relative_to(lab)
    assert (web / '.vite/manifest.json').is_file()
    with closing(socket.socket()) as port:
        assert port.connect_ex(('127.0.0.1', 13456)) != 0, 'isolated cutover edge is busy'
    output.mkdir()
    env = browser_env(lab, args.engine)
    env.update(LAB_ORIGIN=HOME, LAB_LOGIN=os.environ['LAB_LOGIN'], CUTOVER_EVIDENCE=str(output),
               CUTOVER_SCENARIO=args.scenario)
    with TemporaryDirectory(dir=lab) as temp, database('a') as db:
        work = Path(temp)
        store = work / 'files'
        store.mkdir()
        archive = work / 'base'
        restore(db, archive, dump('reference', archive))
        assets = build(work, web, old_endpoint())
        assert verify(work) == set(assets)
        with closing(socket.socket()) as port:
            port.bind(('127.0.0.1', 0))
            origin_port = port.getsockname()[1]
        assert origin_port != 13456
        script = dict(session='cutover-session.mjs', voice='cutover-voice.mjs').get(args.scenario, 'cutover-mobile.mjs')
        client = sp.Popen(['node', 'tests/' + script], stdin=sp.PIPE, stdout=sp.PIPE,
                          cwd=ROOT / 'web', env=env)
        try:
            voice = recorder(db, work, lab) if args.scenario == 'voice' else nullcontext()
            with voice as fixture, serve(work, f'http://127.0.0.1:{origin_port}/api'):
                check_current_assets(work, web)
                with old(db, store) as upstream, serve(work, upstream, origin_port):
                    cycle(client, 'open-81')
                if args.scenario == 'session':
                    # A unique, synthetic login crosses its real server-side idle limit.
                    assert sql(db, "UPDATE sessions SET last_active=NOW()-interval '45 days' "
                                   "WHERE device_info='AsteringCutoverIdleExpiry' RETURNING 1") == '1'
                cycle(client, 'maintenance-1')
                if fixture:
                    voice_switch(client, fixture, db, work, store, web, origin_port)
                else:
                    with cutover_candidate(db, store, web, args.scenario) as upstream, serve(work, upstream, origin_port):
                        cycle(client, 'move-3')
                    cycle(client, 'maintenance-2')
                with old(db, store) as upstream, serve(work, upstream, origin_port):
                    cycle(client, 'back-81')
            assert client.wait(timeout=15) == 0
        finally:
            if client.poll() is None:
                client.terminate()
                client.wait(timeout=15)


if __name__ == '__main__':
    main()
