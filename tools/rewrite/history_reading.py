"""Check history and snapshot reading in a disposable, loopback-only browser application."""

import argparse
import os
from pathlib import Path
import re

from browser_apps import app_copy
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('evidence')
    parser.add_argument('engine', choices=('chromium', 'firefox', 'webkit'))
    parser.add_argument('--mode', choices=('record', 'verify'), default='verify')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    if not re.fullmatch(r'history-reading-[a-z0-9-]+', args.evidence):
        parser.error('Evidence directory must start with history-reading-')
    output = lab / args.evidence
    output.mkdir()
    with app_copy('candidate', preview_root(args.bundle)) as (origin, db):
        env = browser_env(lab, args.engine)
        env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, HISTORY_VERSION='candidate', HISTORY_EVIDENCE=str(output),
                   SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'], HISTORY_READING_MODE=args.mode)
        return browser_test(origin, 'tests/history-reading.mjs', cwd=ROOT / 'web', env=env, isolated=True)


if __name__ == '__main__':
    raise SystemExit(main())
