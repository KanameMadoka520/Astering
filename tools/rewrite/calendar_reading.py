"""Check calendar readability in a disposable, loopback-only browser application."""

import argparse
import json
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
    parser.add_argument('--mode', choices=('record', 'verify', 'page-zoom'), default='verify')
    args = parser.parse_args()
    if args.mode == 'page-zoom' and args.engine != 'chromium':
        parser.error('Native page zoom is driven by the Chromium extensions API')
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    if not re.fullmatch(r'calendar-reading-[a-z0-9-]+', args.evidence):
        parser.error('Evidence directory must start with calendar-reading-')
    output = lab / args.evidence
    output.mkdir()
    with app_copy('candidate', preview_root(args.bundle)) as (origin, _):
        payload = json.dumps(dict(origin=origin, password=os.environ['LAB_LOGIN'], output=str(output), mode=args.mode))
        return browser_test(origin, 'tests/calendar-reading.mjs', cwd=ROOT / 'web', env=browser_env(lab, args.engine),
                            isolated=True, payload=payload)


if __name__ == '__main__':
    raise SystemExit(main())
