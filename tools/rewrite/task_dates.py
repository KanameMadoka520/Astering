"""Check task timestamps and due dates in two disposable applications."""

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


def fixture(db):
    task = sql(db, """
        WITH owner AS (SELECT id FROM users WHERE username = 'reader'),
             source AS (
                 SELECT id, owner_id FROM projects WHERE owner_id = (SELECT id FROM owner)
                 AND NOT is_archived ORDER BY id LIMIT 1
             )
        INSERT INTO tasks (title, project_id, created_by_id, "index", done, done_at, created, updated)
        SELECT 'Task timestamps fixture', source.id, source.owner_id,
               COALESCE((SELECT max("index") FROM tasks WHERE project_id = source.id), 0) + 1,
               true, '2022-07-27 21:00:00+00', '2022-07-25 12:00:00+00', '2022-07-26 13:15:00+00'
        FROM source
        RETURNING id
        """)
    assert task.isdigit()
    return task


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('output', type=Path)
    options.add_argument('web', type=Path)
    options.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    options.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    args = options.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/task-dates.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir(exist_ok=False)
    codes = []
    for version in ('legacy', 'candidate') if args.version == 'both' else (args.version,):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, APP_DATE_TASK=fixture(db),
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=220)
            codes.append(result.returncode)
            print('Result', version, args.engine, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
