"""Verify project navigation against an isolated HTTPS workspace."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import socket
import subprocess
from tempfile import TemporaryDirectory

from media_flow import application
from browser_accounts import proxy
from browser_env import browser_env
from restore import ROOT, database, dump, restore, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('case', choices=('rail', 'context', 'announcement'))
    parser.add_argument('output', type=Path)
    parser.add_argument('web', type=Path, nargs='+')
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    parser.add_argument('--observe', action='store_true', help='record a single context baseline without requiring the new count')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    builds = [path.resolve(strict=True) for path in args.web]
    assert output.is_relative_to(lab) and all(web.is_relative_to(lab) for web in builds)
    paired = len(builds) > 1
    assert not args.observe or (args.case == 'context' and not paired)
    if paired:
        assert args.case == 'context' and len(builds) == 4
        assert builds[0] == builds[3] and builds[1] == builds[2] and builds[0] != builds[1]
    output.mkdir(mode=0o700, exist_ok=False)
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        archived = root / 'reference.dump'
        restore(db, archived, dump('reference', archived))
        files = root / 'files'
        files.mkdir()
        for index, web in enumerate(builds):
            folder = output / str(index + 1)
            folder.mkdir()
            print('Web', index + 1, sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
            with socket.socket() as listener:
                listener.bind(('127.0.0.1', 0))
                port = listener.getsockname()[1]
            base = f'https://127.0.0.1:{port}'
            tls = root / ('edge-' + str(index))
            tls.mkdir()
            with application(db, files, web, base) as internal, proxy(tls, port, internal):
                settings = dict(
                    base=base, folder=str(folder), password=os.environ['LAB_LOGIN'],
                    case=args.case, enforce=not args.observe and (not paired or index in (1, 2)),
                )
                subprocess.run(
                    ['node', 'tests/project-rail-flows.mjs'], cwd=ROOT / 'web',
                    env=browser_env(lab, args.engine), input=json.dumps(settings), text=True, timeout=220, check=True,
                )


if __name__ == '__main__':
    main()
