"""Measure the real board cover requests made by two disposable applications."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from restore import ROOT, verify_lab
from roundtrip import clients


def fixture(origin):
    req, owner, reader = clients(origin + '/api', ('reader', 'editor'))
    with owner, reader:
        project = req('/projects', {'title': 'Viewport cover fixture'}, status=201)['id']
        req(f'/projects/{project}/users', {'username': 'editor', 'permission': 0}, status=201)
        view = next(row for row in req(f'/projects/{project}')['views'] if row['view_kind'] == 'kanban')
        cards = req(f'/projects/{project}/tasks/bulk', {'tasks': [
            {'title': f'Cover sample {n:02}', 'bucket_id': view['default_bucket_id']} for n in range(1, 21)
        ]}, status=201)['tasks']
        image = (ROOT / 'frontend/tests/fixtures/image-blue.png').read_bytes()
        attachments = {}
        for card in cards:
            task = int(card['id'])
            upload = owner.post(origin + f'/api/v2/tasks/{task}/attachments',
                               files={'files': ('cover.png', image, 'image/png')}, timeout=15)
            assert upload.status_code in (200, 201), upload.status_code
            attachment = int(upload.json()['success'][0]['id'])
            stored = req(f'/tasks/{task}', [{'op': 'replace', 'path': '/cover_image_attachment_id',
                                            'value': attachment}], method='PATCH')
            assert stored['cover_image_attachment_id'] == attachment
            attachments[task] = attachment
    return dict(project=project, view=view['id'], lane=view['default_bucket_id'], attachments=attachments)


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('output', type=Path)
    options.add_argument('web', type=Path)
    options.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    options.add_argument('--only-visible', action='store_true')
    options.add_argument('--coalesced', action='store_true')
    args = options.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/board-parity-media.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    output.mkdir(exist_ok=False)
    codes = []
    for version in ('legacy', 'candidate') if args.version == 'both' else (args.version,):
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, 'chromium')
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
                       APP_VERSION=version, BOARD_MEDIA_FIXTURE=json.dumps(fixture(origin)),
                       BOARD_MEDIA_ONLY_VISIBLE=str(int(args.only_visible)),
                       BOARD_MEDIA_COALESCED=str(int(args.coalesced)),
                       SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
            result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=160)
            codes.append(result.returncode)
            print('Result', version, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
