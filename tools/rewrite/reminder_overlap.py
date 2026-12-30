"""Run the task reminder browser probe in a disposable synthetic lab database."""

import argparse
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from browser_env import browser_env
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', help='prebuilt frontend in ASTERING_LAB_DIR/board/bundles')
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    web = preview_root(args.bundle)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    with database('b') as db, TemporaryDirectory(prefix='astering-reminder-overlap-', dir=lab) as tmp:
        folder = Path(tmp)
        archive = folder / 'reference.dump'
        restore(db, archive, dump('reference', archive), analyze=False)
        archive.unlink()
        files = folder / 'files'
        files.mkdir()
        with browser_backend(db, files, web, JOBS_REMINDERS='0', MAILER_ENABLED='false') as origin:
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = sp.run(['node', 'tests/reminder-overlap.mjs'], cwd=ROOT / 'web', env=env, timeout=160)
            return result.returncode


if __name__ == '__main__':
    raise SystemExit(main())
