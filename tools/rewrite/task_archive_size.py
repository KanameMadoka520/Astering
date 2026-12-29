"""Round-trip a native personal ZIP with one project over 16 MiB of JSON."""

import argparse
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from identity_contract import user
from restore import database, dump, new, restore, verify_lab
from task_archive_relations import site, wait_for
from traffic_http import sql


MIB = 1024 * 1024
CARDS = 136
WIDE_CARDS = 1930
WIDE_VIEWS = 50
PROJECT = 'Archive size board project'
BOARD = 'Archive size second board'
MIGRATION = '/migration/vikunja-file'


def export(source, password):
    prior = (source('/user/export') or {}).get('id')
    auth = {'password': password}
    source('/user/export/request', auth)

    def published():
        receipt = source('/user/export') or {}
        return receipt.get('id') and receipt['id'] != prior

    wait_for(published, 'A fresh export did not publish')
    return source.send('/user/export/download', auth).content


def grow(db, project, seed, count, *, wide=False):
    # The source card came through the ordinary API at the same field size.
    # Clone it in the disposable database to limit fixture request volume.
    rank_step = 65536 if wide else 2048
    title_width = 4 if wide else 3
    sql(db, f'''WITH cards AS (
        INSERT INTO tasks(project_id,title,description,"index",created_by_id,uid,created,updated)
        SELECT t.project_id,'Archive size card '||lpad(n::text,{title_width},'0'),
               t.description||'<p>Card marker '||n::text||'</p>',n,t.created_by_id,
               'archive-size-'||n::text,t.created,t.updated
        FROM tasks t CROSS JOIN generate_series(2,{count}) g(n)
        WHERE t.id={seed} AND t.project_id={project} RETURNING id,"index"
    ), positions AS (
        INSERT INTO task_positions(task_id,project_view_id,position)
        SELECT c.id,s.project_view_id,s.position+c."index"*{rank_step}
        FROM cards c CROSS JOIN task_positions s WHERE s.task_id={seed}
    ), lanes AS (
        INSERT INTO task_buckets(task_id,project_view_id,bucket_id)
        SELECT c.id,s.project_view_id,s.bucket_id FROM cards c
        CROSS JOIN task_buckets s WHERE s.task_id={seed}
    ) UPDATE project_task_counters SET last_index={count} WHERE project_id={project}''')


def fingerprint(db, project):
    return json.loads(sql(db, f'''SELECT json_build_object(
        'cards', (SELECT json_build_object('count',count(*),'bytes',sum(octet_length(t.description)),
                    'largest',max(octet_length(t.description)),
                    'digest',md5(string_agg(json_build_array(t."index",t.title,md5(t.description))::text,'' ORDER BY t."index")))
                  FROM tasks t WHERE t.project_id={project}),
        'positions', (SELECT json_build_object('count',count(*),
                        'digest',md5(string_agg(json_build_array(v.title,t."index",r.position)::text,'' ORDER BY v.title,t."index")))
                      FROM task_positions r JOIN tasks t ON t.id=r.task_id
                      JOIN project_views v ON v.id=r.project_view_id WHERE t.project_id={project}),
        'buckets', (SELECT json_build_object('count',count(*),
                      'digest',md5(string_agg(json_build_array(v.title,t."index",b.title)::text,'' ORDER BY v.title,t."index")))
                    FROM task_buckets r JOIN tasks t ON t.id=r.task_id JOIN buckets b ON b.id=r.bucket_id
                    JOIN project_views v ON v.id=r.project_view_id WHERE t.project_id={project})
    )'''))


def inspect(blob, expected, *, large, wide=False):
    with ZipFile(BytesIO(blob)) as archive:
        info = archive.getinfo('data.json')
        text = archive.read(info).decode()
        assert (info.file_size > 16 * MIB) == large
        assert info.file_size < 32 * MIB and len(blob) < (8 * MIB if wide else MIB)
        if wide:
            decoder = json.JSONDecoder()
            lengths = []
            project_start = text.index(f'"title":{json.dumps(PROJECT)}')
            for field, summary in (('positions', 'positions'), ('task_buckets', 'buckets'), ('tasks', 'cards')):
                marker = f'"{field}":['
                start = text.index(marker, project_start) + len(marker) - 1
                rows, end = decoder.raw_decode(text, start)
                assert len(rows) == expected[summary]['count'], f'{field} contains {len(rows)} rows'
                lengths.append(len(text[start:end].encode()))
                del rows
            assert sum(lengths[:2]) > 16 * MIB, f'Native layout arrays only total {sum(lengths[:2])} bytes'
            print(f'PASS native layout JSON: positions={lengths[0]} bytes, task_buckets={lengths[1]} bytes', flush=True)
        else:
            [project] = [row for row in json.loads(text) if row['title'] == PROJECT]
            assert len(project['tasks']) == expected['cards']['count']
            assert len(project['positions']) == expected['positions']['count']
            assert len(project['task_buckets']) == expected['buckets']['count']
            assert BOARD in {view['title'] for view in project['views']}
        print(f'PASS native ZIP: data.json={info.file_size} bytes, ZIP={len(blob)} bytes, '
              f'cards={expected["cards"]["count"]}, view positions={expected["positions"]["count"]}', flush=True)


def project_id(reader):
    return next((row['id'] for row in reader('/projects')['items'] if row['title'] == PROJECT), None)


def reimport(db, reader, contents, expected):
    assert project_id(reader) is None
    reply = reader.send(MIGRATION + '/migrate', files={'import': ('archive.zip', contents)}, code=None)
    if reply.status_code != 200:
        assert project_id(reader) is None and reader(MIGRATION + '/status')['id'] == 0
        error = reply.json()
        raise AssertionError(f'Native ZIP rejected before writing: HTTP {reply.status_code}, code {error.get("code")}')

    def completed():
        row = reader(MIGRATION + '/status')
        return row if row['id'] and not row['finished_at'].startswith('0001') else None

    result = wait_for(completed, 'Import did not reach a terminal state')
    assert not result['error_kind'], result['error_kind']
    project = project_id(reader)
    assert project is not None
    assert fingerprint(db, project) == expected, 'Description, positions or bucket membership changed'
    print(f'PASS native ZIP restore: compared {expected["cards"]["count"]} descriptions and all view placements', flush=True)


def wide_layout(db, source, reader, password):
    # These are ordinary IDs on a mature instance. Wider decimal IDs make the
    # 16 MiB metadata boundary reachable below the normal import item budget.
    for table in ('tasks', 'project_views', 'buckets'):
        sql(db, f"SELECT setval(pg_get_serial_sequence('{table}','id'),600000)")
    project = source.add('/projects', title=PROJECT)
    base_views = len(source(f'/projects/{project}')['views'])
    for i in range(base_views, WIDE_VIEWS):
        source.add(f'/projects/{project}/views', title=f'Archive layout board {i:02}',
                   view_kind='kanban', bucket_configuration_mode='manual')
    seed = source.add(f'/projects/{project}/tasks', title='Archive size card 0001', description='<p>Layout fixture</p>')
    grow(db, project, seed, WIDE_CARDS, wide=True)
    cards = fingerprint(db, project)
    assert cards['cards']['count'] == WIDE_CARDS
    assert cards['positions']['count'] == WIDE_CARDS * WIDE_VIEWS
    layout_items = int(sql(db, f'''SELECT 1+{WIDE_CARDS}+
        (SELECT count(*)*(1+{WIDE_CARDS}) FROM project_views WHERE project_id={project})+
        (SELECT count(*) FROM buckets b JOIN project_views v ON v.id=b.project_view_id WHERE v.project_id={project})'''))
    assert layout_items < 100_000
    print(f'PASS native wide fixture: estimated import items={layout_items}, task descriptions={cards["cards"]["bytes"]} bytes', flush=True)
    archive = export(source, password)
    inspect(archive, cards, large=True, wide=True)
    reimport(db, reader, archive, cards)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--wide', action='store_true', help='run only the native wide-board metadata case')
    options = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        pg = root / 'reference.dump'
        restore(db, pg, dump('reference', pg))
        with new(db, files, enable_registration=True) as base:
            owner, control_owner, large_owner = [user(base) for _ in range(3)]
            source, control, target = (site(base, *account) for account in (owner, control_owner, large_owner))
            if options.wide:
                wide_layout(db, source, target, owner[1]['password'])
                return
            project = source.add('/projects', title=PROJECT)
            source.add(f'/projects/{project}/views', title=BOARD, view_kind='kanban', bucket_configuration_mode='manual')
            pattern = 'Synthetic archive description paragraph. '
            description = '<p>' + (pattern * 4000)[:128 * 1024] + '</p>'
            seed = source.add(f'/projects/{project}/tasks', title='Archive size card 001', description=description)
            assert source(f'/tasks/{seed}')['description'] == description
            sample = fingerprint(db, project)
            assert sample['buckets']['count'] == 2
            small = export(source, owner[1]['password'])
            inspect(small, sample, large=False)
            reimport(db, control, small, sample)

            grow(db, project, seed, CARDS)
            large = fingerprint(db, project)
            assert large['cards']['count'] == CARDS and large['buckets']['count'] == CARDS * 2
            assert large['cards']['bytes'] > 16 * MIB and large['cards']['largest'] < 256 * 1024
            archive = export(source, owner[1]['password'])
            inspect(archive, large, large=True)
            reimport(db, target, archive, large)


if __name__ == '__main__':
    main()
