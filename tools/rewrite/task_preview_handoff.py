"""Exercise task image handoff, removal and permission changes on a synthetic clone."""

import argparse
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from browser_env import browser_env
from restore import ROOT, candidate_binary, database, dump, new, restore, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('web', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    scenario = parser.add_mutually_exclusive_group()
    scenario.add_argument('--check-unrelated', action='store_true',
                          help='also append an unreferenced text attachment')
    scenario.add_argument('--check-preview-recovery', action='store_true',
                          help='exercise transient preview recovery and terminal 403/404 responses')
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    web = args.web.resolve(strict=True)
    output = args.output.resolve()
    assert web.is_relative_to(lab) and output.is_relative_to(lab)
    output.mkdir(mode=0o700, exist_ok=False)
    with candidate_binary().open('rb') as binary:
        print('Rust', file_digest(binary, 'sha256').hexdigest(), flush=True)
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    with TemporaryDirectory(dir=output) as temp, database('a') as db:
        root = Path(temp)
        archive = root / 'reference.dump'
        restore(db, archive, dump('reference', archive))
        files = root / 'files'
        files.mkdir()
        env = browser_env(lab, args.engine)
        env['BOARD_ISOLATED_CLONE'] = db
        with new(db, files, web_root=web) as api, (output / 'browser.log').open('x') as log:
            data = dict(base=api.removesuffix('/api'), password=os.environ['LAB_LOGIN'],
                        checkUnrelated=args.check_unrelated, checkPreviewRecovery=args.check_preview_recovery)
            try:
                result = subprocess.run(['node', 'tests/task-preview-handoff.mjs'], cwd=ROOT / 'web', env=env,
                                        input=json.dumps(data), text=True, stdout=log, stderr=subprocess.STDOUT,
                                        timeout=140, check=False)
                code = result.returncode
            except subprocess.TimeoutExpired:
                print('Browser flow timed out after 140 seconds', file=log)
                code = 124
        (output / 'browser.exit').write_text(f'{code}\n')
        if code:
            raise SystemExit(code)


if __name__ == '__main__':
    main()
