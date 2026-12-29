"""Verify the mobile update prompt with isolated legacy and candidate applications."""

import argparse
import os
from pathlib import Path
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from preview import preview_root
from restore import ROOT, verify_lab
from traffic_http import sql


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('output', type=Path)
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    assert output != lab and output.is_relative_to(lab)
    output.mkdir()
    web = preview_root(args.bundle)
    codes = []
    for version in ('legacy', 'candidate'):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            assert sql(db, """INSERT INTO users(username,password,email,issuer,language,created,updated)
                SELECT 'navigator',password,'navigator@example.test','local','en',now(),now()
                FROM users WHERE username='reader' RETURNING 1""") == '1'
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, APP_INSTALL_CASE='mobile-update',
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/install-flows.mjs'], cwd=ROOT / 'web', env=env, timeout=100)
            print('Result', version, args.engine, result.returncode, flush=True)
            codes.append(result.returncode)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
