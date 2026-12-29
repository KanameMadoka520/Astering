"""Verify uploads from two task surfaces on disposable application copies."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import signal

from browser_apps import app_copy, terminate
from browser_env import browser_env
from browser_loopback import browser_test
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('web', type=Path)
    parser.add_argument('--version', choices=('legacy', 'candidate', 'both'), default='both')
    parser.add_argument('--engine', choices=('chromium', 'webkit'), default='chromium')
    scenario = parser.add_mutually_exclusive_group()
    scenario.add_argument('--observe', action='store_true')
    scenario.add_argument('--phone-retry', action='store_true')
    scenario.add_argument('--direct-retry', action='store_true')
    scenario.add_argument('--pdf-preview', action='store_true')
    scenario.add_argument('--board-rate', action='store_true')
    scenario.add_argument('--detach', action='store_true')
    scenario.add_argument('--paste-image', action='store_true')
    args = parser.parse_args()
    if args.engine != 'chromium' and not (args.detach or args.paste_image):
        parser.error('This engine is currently configured for the detach and paste scenarios only')
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/task-upload-recovery.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir()
    results = []
    for version in ('legacy', 'candidate') if args.version == 'both' else (args.version,):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, BROWSER_ENGINE=args.engine,
                       UPLOAD_OBSERVE=str(int(args.observe)),
                       UPLOAD_PHONE_RETRY=str(int(args.phone_retry)),
                       UPLOAD_DIRECT_RETRY=str(int(args.direct_retry)),
                       UPLOAD_PDF_PREVIEW=str(int(args.pdf_preview)),
                       UPLOAD_BOARD_RATE=str(int(args.board_rate)),
                       UPLOAD_DETACH=str(int(args.detach)),
                       UPLOAD_PASTE_IMAGE=str(int(args.paste_image)),
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            status = browser_test(
                origin, 'tests/' + script.name, cwd=ROOT / 'web', env=env,
                isolated=args.detach and version == 'candidate', timeout=160,
            )
        results.append(status)
        print('Result', version, status, flush=True)
    return int(any(results))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
