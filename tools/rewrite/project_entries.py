"""Exercise project entry, lifecycle and the directory in disposable databases."""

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
    parser.add_argument('--version', choices=('legacy', 'candidate', 'both'), default='both')
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    scenario = parser.add_mutually_exclusive_group()
    scenario.add_argument('--observe', action='store_true')
    scenario.add_argument('--observe-reload', action='store_true')
    scenario.add_argument('--lifecycle', action='store_true')
    scenario.add_argument('--view-return', action='store_true')
    scenario.add_argument('--archive', action='store_true')
    scenario.add_argument('--catalogue', action='store_true')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/project-entry-recovery.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir()
    codes = []
    for version in ('legacy', 'candidate') if args.version == 'both' else (args.version,):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, PROJECT_ENTRY_OBSERVE='reload' if args.observe_reload else str(int(args.observe)),
                       PROJECT_ENTRY_LIFECYCLE=str(int(args.lifecycle)),
                       PROJECT_ENTRY_VIEW_RETURN=str(int(args.view_return)),
                       PROJECT_ENTRY_ARCHIVE=str(int(args.archive)),
                       PROJECT_ENTRY_CATALOGUE=str(int(args.catalogue)),
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=160)
        codes.append(result.returncode)
        print('Result', version, args.engine, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
