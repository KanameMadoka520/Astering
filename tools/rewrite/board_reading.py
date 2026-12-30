"""Measure touchscreen detail reads on a disposable clone of the ATLAS board."""

import argparse
from collections import Counter
from hashlib import file_digest
import json
from math import ceil
import os
from pathlib import Path
import re
from statistics import median
from tempfile import TemporaryDirectory

import requests

from browser_bandwidth import Link
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, candidate_binary, database, dump, new, out, psql, restore, verify_lab

SCRIPT = 'tests/board-long-reading.mjs'
WATERFALL_SCRIPT = 'tests/board-reading-waterfall.mjs'
PUBLIC_ASSET = re.compile(r'[a-zA-Z0-9._-]+-[a-zA-Z0-9_-]{8}\.[a-z0-9]+')


def sha(path):
    with path.open('rb') as stream:
        return file_digest(stream, 'sha256').hexdigest()


def markup(marker, kib, media):
    heading = f'<h4>{marker}</h4>'
    if isinstance(media, str):
        heading += f'<p><img data-src="{media}" src="#" alt="Synthetic ridge survey"></p>'
    else:
        heading += '<ul data-type="taskList">' + ''.join(
            f'<li data-type="taskItem" data-task-id="field-{i}" data-checked="{str(i % 2 == 0).lower()}">'
            f'<p>Calibration checkpoint {i}</p></li>' for i in range(1, 9)
        ) + '</ul>'
    end = f'<p>End {marker}</p>'
    # Distinct repeated paragraphs avoid one very long text node and keep the
    # precise UTF-8 byte budget equal for the two media shapes.
    unit = 'Survey observation of the northern slope, sample window, and equipment check. '
    chunks = []
    remaining = kib * 1024 - len(heading) - len(end)
    for i in range(remaining // 240):
        text = f'{i:04d} ' + unit * 4
        chunks.append('<p>' + text[:233] + '</p>')
    padding = remaining - sum(map(len, chunks))
    if padding:
        chunks.append('<p>' + ('x' * max(0, padding - 7)) + '</p>' if padding >= 7 else ' ' * padding)
    value = heading + ''.join(chunks) + end
    assert len(value.encode('utf-8')) == kib * 1024
    return value


def seed(origin):
    with requests.Session() as client:
        client.trust_env = False

        def send(method, path, *, status=(200,), **options):
            response = client.request(method, origin + '/api/v2' + path, timeout=20,
                                      allow_redirects=False, **options)
            if response.status_code not in status:
                raise RuntimeError(f'Fixture {method} returned {response.status_code}')
            return response.json()

        login = send('POST', '/login', json={'username': 'mapper', 'password': os.environ['LAB_LOGIN']})
        client.headers['Authorization'] = 'Bearer ' + login['token']
        project = next(project for project in send('GET', '/projects?per_page=50')['items']
                       if project['identifier'] == 'ATLAS')
        view = next(view for view in project['views'] if view['view_kind'] == 'kanban')
        board_path = f'/projects/{project["id"]}/{view["id"]}'
        read_path = f'/projects/{project["id"]}/views/{view["id"]}/buckets/tasks'
        lane = send('GET', read_path, params={'per_page': 25, 'sort_by': 'position', 'order_by': 'asc'})['items'][0]
        assert len(lane['tasks']) >= 4
        image = (ROOT / 'frontend/tests/fixtures/image-blue.png').read_bytes()
        fixture = {'board': board_path, 'pairs': {}}
        for i, shape in enumerate(('image', 'checklist')):
            pair = []
            for j, kib in enumerate((16, 64)):
                card = lane['tasks'][i * 2 + j]
                task = int(card['id'])
                task_path = f'/tasks/{task}'
                attachment = None
                if shape == 'image':
                    result = send('POST', task_path + '/attachments', status=(200, 201),
                                  files={'files': ('synthetic-ridge.png', image, 'image/png')})
                    attachment = int(result['success'][0]['id'])
                marker = f'AB body {shape} {kib}'
                source = f'/api/v1{task_path}/attachments/{attachment}' if attachment else None
                body = markup(marker, kib, source)
                send('PATCH', task_path, headers={'Content-Type': 'application/json-patch+json'},
                     json=[{'op': 'replace', 'path': '/description', 'value': body}])
                saved = send('GET', task_path)
                description = saved['description']
                size = len(description.encode('utf-8'))
                assert saved['id'] == task and abs(size - kib * 1024) <= 64
                assert description.startswith(f'<h4>{marker}</h4>') and description.endswith(f'<p>End {marker}</p>')
                if attachment:
                    assert f'data-src="{source}"' in description and 'src="#"' in description
                else:
                    assert description.count('data-type="taskItem"') == 8
                pair.append(dict(id=task, title=card['title'], marker=marker, kib=kib, size=size,
                                 attachment=attachment))
            fixture['pairs'][shape] = pair
        return fixture


def rollup(rows):
    for phase in ('first', 'adjacent', 'reopen'):
        relevant = [row for row in rows if row['phase'] == phase]
        groups = Counter((row['shape'], row['kib']) for row in relevant)
        print('Samples', phase, len(relevant), groups)
        for field in ['boardMs', 'primary', 'body', 'titlePaint', 'previewDecoded', 'longestTask']:
            values = sorted(row[field] for row in relevant if row[field] is not None)
            if not values:
                continue
            print(field, len(values), 'ms median', round(median(values), 1),
                  'p95', values[ceil(.95 * len(values)) - 1], 'max', values[-1])
        print('longTasks', sum(row['longTasks'] for row in relevant),
              'detail', sum(row['detailRequests'] for row in relevant),
              'preview', sum(row['previewRequests'] for row in relevant))


def series(lab, web, target, root, *, slow, smoke):
    # The fixture and up to eight browser contexts sign in to a fresh server.
    count, rounds = (1, 1) if smoke else (3, 4)
    waterfall = target.with_name('waterfalls.jsonl')
    public_assets = sorted(p.name for p in (web / 'assets').iterdir()
                           if PUBLIC_ASSET.fullmatch(p.name) and p.is_file())
    assert public_assets
    archive = root / 'reference.dump'
    snapshot = dump('reference', archive)
    print('Reference', snapshot.hex())
    reference = None
    for turn in range(1, count + 1):
        with TemporaryDirectory(prefix=f'turn-{turn}-', dir=root) as work, database('a') as db:
            restore(db, archive, snapshot)
            assert out(*psql, db, '-c', "SELECT count(*) FROM tasks t JOIN projects p "
                       "ON p.id=t.project_id WHERE p.identifier='ATLAS'") == '10000'
            files = Path(work) / 'files'
            files.mkdir()
            with new(db, files, web_root=web) as api:
                origin = api.removesuffix('/api')
                fixture = seed(origin)
                if reference is None:
                    reference = fixture
                assert fixture == reference
                env = browser_env(lab, 'chromium')
                env.update(
                    LAB_ORIGIN=origin, LAB_LOGIN=os.environ['LAB_LOGIN'], BOARD_ISOLATED_CLONE=db,
                    LONG_BODY_RUN=json.dumps(dict(fixture=fixture, rounds=rounds, turn=turn, slow=slow,
                                                  publicAssets=public_assets)),
                    MEASURE_TARGET=str(target), WATERFALL_TARGET=str(waterfall),
                )
                status = browser_test(
                    origin, SCRIPT, cwd=ROOT / 'web', env=env, isolated=True,
                    timeout=60 * rounds * 2 + 30, link=Link() if slow else None,
                )
                if status:
                    raise SystemExit(status)
        print('PASS cloned ATLAS turn', turn)
    rows = [json.loads(line) for line in target.read_text().splitlines()]
    assert len(rows) == count * rounds * 6
    assert all(row['slow'] == slow for row in rows)
    assert Counter(row['phase'] for row in rows) == {
        phase: count * rounds * 2 for phase in ('first', 'adjacent', 'reopen')
    }
    journeys = [json.loads(line) for line in waterfall.read_text().splitlines()]
    assert len(journeys) == count * rounds * 2
    keys = ('turn', 'round', 'shape', 'slow', 'boardMs')
    assert {tuple(row[k] for k in keys) for row in journeys} == {
        tuple(row[k] for k in keys) for row in rows if row['phase'] == 'first'
    }
    rollup(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('evidence')
    parser.add_argument('--weak', action='store_true', help='768 kbit/s per direction and 180 ms round trip')
    parser.add_argument('--smoke', action='store_true', help='two cold sessions to check the fixture')
    args = parser.parse_args()
    if not __debug__ or not re.fullmatch(r'board-reading-[a-z0-9][a-z0-9-]{0,40}', args.evidence):
        parser.error('Use normal Python assertions and an unused board-reading-* name')
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    verify_lab()
    web = preview_root(args.bundle)
    assert (lab / (args.bundle + '-bundle.exit')).read_text().strip() == '0'
    app = candidate_binary()
    check = [app, web / '.vite/manifest.json', Path(__file__), ROOT / 'web' / SCRIPT,
             ROOT / 'web' / WATERFALL_SCRIPT]
    inputs = {path.name: sha(path) for path in check}
    build = dict(bundle=args.bundle, profile=app.parent.name, weak=args.weak, smoke=args.smoke, inputs=inputs)
    print('Freeze', build)
    output = lab / args.evidence
    output.mkdir()
    target = output / 'samples.jsonl'
    (output / 'build.json').write_text(json.dumps(build, indent=2) + '\n')
    with TemporaryDirectory(dir=output) as temp:
        series(lab, web, target, Path(temp), slow=args.weak, smoke=args.smoke)
    assert {path.name: sha(path) for path in check} == inputs
    print('PASS', sha(target), 'cleanup complete')


if __name__ == '__main__':
    main()
