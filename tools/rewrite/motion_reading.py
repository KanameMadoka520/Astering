"""Check reduced motion and forced colors on a disposable web instance."""

import argparse
import os
import re
from pathlib import Path

from browser_apps import app_copy
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('evidence')
    parser.add_argument('--width', type=int, choices=(390, 1366))
    parser.add_argument('--record', action='store_true', help='record baseline visual differences')
    args = parser.parse_args()
    if not re.fullmatch(r'motion-reading-[a-z0-9][a-z0-9-]{0,40}', args.evidence):
        parser.error('expected a unique motion-reading evidence directory')
    verify_lab()
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = lab / args.evidence
    output.mkdir()
    with app_copy('candidate', preview_root(args.bundle)) as (origin, db):
        env = browser_env(lab, 'chromium')
        env.update(
            LAB_ORIGIN=origin,
            LAB_DATABASE=db,
            HISTORY_VERSION='candidate',
            HISTORY_EVIDENCE=str(output),
            SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'],
            MOTION_WIDTH=str(args.width or ''),
            MOTION_RECORD='1' if args.record else '0',
        )
        return browser_test(origin, 'tests/motion-reading.mjs', cwd=ROOT / 'web', env=env, isolated=True)


if __name__ == '__main__':
    os.umask(0o077)
    raise SystemExit(main())
