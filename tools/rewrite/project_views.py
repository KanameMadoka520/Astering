"""Exercise the two project-view applications in separate disposable databases."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from restore import ROOT, verify_lab
from traffic_http import sql


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('suite', choices=('gantt', 'table', 'list', 'listperf', 'privacy', 'catalogue', 'background', 'layouts'))
    options.add_argument('output', type=Path)
    options.add_argument('web', type=Path)
    options.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    options.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    options.add_argument('--observe', action='store_true')
    args = options.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/project-views-flows.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir(mode=0o700, exist_ok=False)
    versions = ('legacy', 'candidate') if args.version == 'both' else (args.version,)
    codes = []
    for version in versions:
        folder = output / version
        folder.mkdir()
        with app_copy(version, web) as (origin, db):
            if args.suite == 'catalogue':
                assert sql(db, """WITH created AS (
                    INSERT INTO users(username,password,email,issuer,language,created,updated)
                    SELECT fixture.username,seed.password,fixture.username || '@example.test','local','en',now(),now()
                    FROM (VALUES ('catalogue-owner'),('catalogue-viewer')) AS fixture(username)
                    CROSS JOIN users AS seed WHERE seed.username='reader' RETURNING 1
                ) SELECT count(*) FROM created""") == '2'
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(folder), APP_VERSION=version,
                       APP_VIEWS_CASE=args.suite, APP_VIEWS_OBSERVE='1' if args.observe else '0',
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            print('Starting', version, args.engine, args.suite, flush=True)
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=220)
            codes.append(result.returncode)
            print('Result', version, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
