"""Exercise board backdrops in a disposable, loopback-only browser application."""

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
from roundtrip import clients
from traffic_http import sql


def fixture(origin, db):
    sql(db, "UPDATE users SET language='en' WHERE username IN ('reader','editor','visitor')")
    request, owner = clients(origin + '/api', ('reader',))
    with owner:
        project = request('/projects', {'title': 'Windward landscape survey'}, status=201)
        project_id = project['id']
        path = f'/projects/{project_id}'
        request(path + '/users', {'username': 'editor', 'permission': 0}, status=201)
        view = next(item for item in request(path)['views'] if item['view_kind'] == 'kanban')
        card = request(path + '/tasks', {'title': 'Count shoreline markers', 'bucket_id': view['default_bucket_id']}, status=201)
        endpoint = origin + '/api/v2'
        fixtures = ROOT / 'frontend/tests/fixtures'
        photo = (fixtures / 'image.jpg').read_bytes()
        uploaded = owner.put(endpoint + path + '/backgrounds/upload', files={'background': ('shore.jpg', photo, 'image/jpeg')},
                             headers={'X-Vikunja-Image-Mode': 'original'}, timeout=15, allow_redirects=False)
        assert uploaded.status_code == 200, uploaded.status_code
        picture = owner.get(endpoint + path + '/background', timeout=10, allow_redirects=False)
        assert picture.status_code == 200 and picture.content == photo
        cover = owner.post(endpoint + f'/tasks/{card["id"]}/attachments',
                           files={'files': ('cover.png', (fixtures / 'image-blue.png').read_bytes(), 'image/png')},
                           timeout=15, allow_redirects=False)
        assert cover.status_code in (200, 201), cover.status_code
        attachment = cover.json()['success'][0]['id']
        updated = request(f'/tasks/{card["id"]}', [{'op': 'replace', 'path': '/cover_image_attachment_id',
                                                    'value': attachment}], method='PATCH')
        assert updated['cover_image_attachment_id'] == attachment
        return dict(project=project, view=view['id'], card=card, bytes=len(photo),
                    ownerToken=owner.headers['Authorization'].removeprefix('Bearer '))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('evidence')
    parser.add_argument('--mode', choices=('legacy', 'before', 'after', 'cache', 'cache-before', 'identity', 'live', 'gap', 'module'),
                        default='after')
    parser.add_argument('--width', type=int, choices=(320, 390, 1366))
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    assert re.fullmatch(r'board-backdrop-[a-z0-9-]+', args.evidence)
    output = lab / args.evidence
    output.mkdir()
    web = preview_root(args.bundle)
    manifest = json.loads((web / '.vite/manifest.json').read_bytes())
    picture_asset = '/' + manifest['src/backdrops/Picture.svelte']['file']
    version = 'legacy' if args.mode == 'legacy' else 'candidate'
    with app_copy(version, web, project_access=args.mode in ('live', 'gap')) as (origin, db):
        payload = dict(base=origin, password=os.environ['LAB_LOGIN'], mode=args.mode, output=str(output), pictureAsset=picture_asset,
                       widths=[args.width] if args.width else [320, 390, 1366], **fixture(origin, db))
        return browser_test(origin, 'tests/board-backdrop.mjs', cwd=ROOT / 'web', env=browser_env(lab, 'chromium'),
                            isolated=True, payload=json.dumps(payload))


if __name__ == '__main__':
    raise SystemExit(main())
