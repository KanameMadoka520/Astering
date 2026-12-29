"""Exercise real project backgrounds and missing write acknowledgments."""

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
    parser.add_argument('--observe', action='store_true')
    parser.add_argument('--case', choices=('writes', 'revocation', 'pending-revocation'), default='writes')
    parser.add_argument('--version', choices=('legacy', 'candidate'), default='candidate')
    args = parser.parse_args()
    if args.version == 'legacy' and args.case != 'pending-revocation':
        parser.error('the legacy version is only used for the pending-revocation comparison')
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/project-background.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir()
    with app_copy(args.version, web) as (origin, db):
        env = browser_env(lab, 'chromium')
        env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(output),
                   BACKGROUND_OBSERVE=str(int(args.observe)), BACKGROUND_CASE=args.case,
                   BACKGROUND_VERSION=args.version,
                   SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
        result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=160)
    return result.returncode


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
