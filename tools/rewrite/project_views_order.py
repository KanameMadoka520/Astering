"""Compare view drag ordering in disposable legacy and candidate applications."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('web', type=Path)
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    parser.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/project-views-order.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir(exist_ok=False)
    versions = ('legacy', 'candidate') if args.version == 'both' else (args.version,)
    codes = []
    for version in versions:
        folder = output / version
        folder.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(folder), APP_VERSION=version,
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=160)
            codes.append(result.returncode)
            print('Result', version, args.engine, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
