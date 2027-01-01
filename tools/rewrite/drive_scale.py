"""Dense private libraries on a disposable .81 database and loopback web server."""
import os
from pathlib import Path
import statistics
import subprocess as sp
import tempfile
import time
from urllib.parse import urlencode

from restore import ROOT, database, verify_lab, new, old, out, psql, dump, restore, drive, session


def fixtures(sql, files):
    # 6,001 files, 19 trashed, 117 mutually private. Exercise the last partial page.
    image = drive['png']()
    text = b'synthetic'
    for i in range(1, 6138):
        (files / str(i)).write_bytes(image if i % 10 == 0 else text)
    sql(f"""
        INSERT INTO files (id,name,mime,size,created,created_by_id)
        SELECT i, CASE WHEN i=6 THEN repeat('🌐',240)||'阶段资料.txt'
                       WHEN i=4 THEN '进度100%.txt' WHEN i=5 THEN '进度100X.txt'
                       ELSE '北站观测记录-'||lpad(i::text,5,'0')||CASE WHEN i%10=0 THEN '.png' ELSE '.txt' END END,
          CASE WHEN i%10=0 THEN 'image/png' ELSE 'text/plain' END,
          CASE WHEN i%10=0 THEN {len(image)} ELSE {len(text)} END,
          '2026-01-01'::timestamp + i * interval '1 minute',u.id
        FROM generate_series(1,6137) i JOIN users u ON u.username=CASE WHEN i>6020 THEN 'visitor' ELSE 'mapper' END;
        SELECT setval('files_id_seq',6137);
        INSERT INTO drive_files (file_id,owner_id,category,pinned,trashed_at,revision)
        SELECT id,created_by_id,
          CASE WHEN id>6020 THEN 'other-account' WHEN id=6 THEN repeat('🌐',100)
               WHEN id%3=0 THEN '地形' ELSE '测区-'||lpad(id::text,5,'0') END,
          id%100=0,CASE WHEN id BETWEEN 6002 AND 6020 THEN '2026-01-10'::timestamp END,1
        FROM files;
        ANALYZE files; ANALYZE drive_files;
    """)


def responses(base):
    owner = session(base, 'mapper')
    other = session(base, 'visitor')
    checks = [
        ({}, 6001), ({'page': 101}, 6001), ({'page': 102}, 6001), ({'pinned': 'true'}, 60),
        ({'category': '地形', 'page': 34}, 1999), ({'search': '阶段资料'}, 1),
        ({'search': '进度100%'}, 2), ({'search': '进度100_'}, 2), ({'images': 'true'}, 600),
        ({'trash': 'true'}, 19), ({'file_id': 6021}, 0), ({'category': '🌐'*100}, 1),
    ]
    outputs = []
    for query, n in checks:
        r = owner('/drive/files?' + urlencode(query))
        body = r.json()
        ids = [row['file_id'] for row in body['files']]
        assert 'other-account' not in body['categories'] and all(i <= 6020 for i in ids)
        assert len(ids) == min(60, max(n - (query.get('page', 1)-1)*60, 0)) and body['total'] == n, (
            list(query), body['total'], n, len(ids))
        outputs.append((n, ids, body['bytes'], sorted(body['categories'])))
    assert outputs[1][1] == [1]
    result = other('/drive/files').json()
    assert result['total'] == 117 and result['categories'] == ['other-account']
    assert all(f['file_id'] > 6020 for f in result['files'])
    assert not other('/drive/files?file_id=6').json()['files']
    print('PASS 12 filtered pages, 117 private records and two foreign identifiers', flush=True)
    return outputs


def index_contract(base):
    owner = session(base, 'mapper')
    other = session(base, 'visitor')
    key = 'x-astering-drive-index'

    def page(tag, n=1, who=owner):
        reply = who('/drive/files?page=' + str(n), **{key:tag})
        assert 'no-store' in reply.headers['Cache-Control']
        return reply

    first = page('accept')
    signature = first.headers[key]
    assert len(signature) == 64 and len(first.json()['categories']) == 4016
    raw = owner('/drive/files?page=101')
    assert key not in raw.headers
    reduced = page(signature, 101)
    assert reduced.headers[key] == 'unchanged'
    data = reduced.json()
    assert data['categories'] == []
    data['categories'] = first.json()['categories']
    assert data == raw.json()
    assert page('stale').json() == first.json()
    assert page(signature, who=other).json()['categories'] == ['other-account']
    print('PASS index scope, opt-in and full page equality', len(raw.content), '->',
          len(reduced.content), 'decoded bytes', flush=True)
    file = owner('/drive/files?file_id=5').json()['files'][0]
    for category in ('北站待归档', file['category']):
        body = dict(action='edit', revision=file['revision'], pinned=file['pinned'],
                    name=file['file']['name'], category=category)
        file = owner('/drive/files/5', method='PATCH', body=body).json()
        check = page(signature, 101)
        if category == '北站待归档':
            assert check.headers[key] not in ('unchanged',signature)
            assert category in check.json()['categories']
        else:
            assert check.headers[key] == 'unchanged'
    print('PASS current request rechecks actual category names after rename and undo', flush=True)


def sample(base, paths):
    owner = session(base, 'mapper')
    for query in paths:
        samples = []
        for _ in range(21):
            start = time.monotonic_ns()
            response = owner('/drive/' + query)
            samples.append((time.monotonic_ns()-start)/1e6)
        values = sorted(samples[1:])
        print(query, 'HTTP median %.1f p95 %.1f ms %d B decoded' % (
            statistics.median(values), values[18], len(response.content)), flush=True)


def project_library(base, db):
    owner = session(base, 'mapper')
    project = owner('/projects', body={'title': 'Synthetic library'}, code=201).json()['id']
    first, second = [owner(f'/projects/{project}/tasks', body={'title': title}, code=201).json()['id']
                     for title in ('Initial handover', 'Shared work')]
    out(*psql, db, '-c', f"""
        INSERT INTO task_attachments(task_id,file_id,created_by_id,created)
          SELECT {first},id,created_by_id,created FROM files WHERE id<=6000 AND id%3=0
          UNION ALL SELECT {second},id,created_by_id,created FROM files WHERE id<=6000 AND id%6=0;
        ANALYZE task_attachments;
    """)
    overview = f'project-files?project_id={project}'
    files = owner('/drive/' + overview).json()
    assert files['total'] == 2000 and len(files['files']) == 60
    assert all(r['occurrences'] == (2 if r['file']['id'] % 6 == 0 else 1) for r in files['files'])
    assert owner('/drive/' + overview + '&file_id=6').json()['total'] == 2
    unused = owner('/drive/files?orphan=true').json()
    assert unused['total'] == 4001 and all(r['file_id'] % 3 for r in unused['files'])
    assert owner('/drive/files?orphan=true&file_type=image').json()['total'] == 400
    print('PASS 3,000 task attachments, 2,000 distinct files, 4,001 unused originals', flush=True)
    sample(base, ['files?orphan=true', 'files?orphan=true&file_type=image', overview, overview + '&page=34'])


def main():
    os.umask(0o077)
    verify_lab()
    folder = Path(os.environ['ASTERING_LAB_DIR']).resolve() / 'drive-scale'
    folder.mkdir(exist_ok=True, mode=0o700)
    assert folder.resolve() == folder
    results = Path(tempfile.mkdtemp(dir=folder))
    web = Path(os.environ.get('A3_WEB',ROOT/'web/dist'))
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'dump'
        restore(db, archive, dump('reference', archive))
        fixtures(lambda query:out(*psql,db,"-c",query),files)
        with old(db,files) as base:
            previous = responses(base)
        if not os.environ.get('DRIVE_BASELINE'):
            from archive_http import cli
            cli(db, files, 'migrate', 'up')
        with new(db,files,web_root=web) as base:
            if not os.environ.get('DRIVE_BASELINE'):
                assert responses(base) == previous
                index_contract(base)
            sample(base, ['files?page=1', 'files?page=101', 'files?category=地形&page=20'])
            if not os.environ.get('DRIVE_BASELINE'):
                project_library(base, db)
            if os.environ.get('ENGINE'):
                env = dict(os.environ, LAB_ORIGIN=base.removesuffix('/api'), WALK_OUTPUT=str(results))
                print('browser evidence', results.name, flush=True)
                with (ROOT/'tools/rewrite/drive/scale.mjs').open('rb') as script:
                    sp.run(['node','--input-type=module'],cwd=ROOT/'web',env=env,stdin=script,check=True,timeout=165)


if __name__ == '__main__':
    main()
