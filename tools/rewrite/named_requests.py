"""Probe named request boundaries on independent .81 and candidate copies.

No external services, original rows or production data. Check row versions,
not just returned errors. Actors are always authenticated in these tests.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import os

from record_options import boot
from restore import created, database, dump, out, psql, restore, verify_lab
from roundtrip import clients


def query(db, sql):
    assert db in created
    return out(*psql, db, '-c', sql)


def snapshot(db):
    tables = ('projects', 'project_views', 'buckets', 'tasks', 'task_positions',
              'task_buckets', 'task_assignees', 'task_relations', 'aster_notes',
              'compass_spaces', 'link_shares', 'teams', 'team_members',
              'users_projects', 'team_projects', 'project_version_schedules', 'saved_filters')
    return query(db, ''.join(f"SELECT '{table}',count(*),"
        f"md5(string_agg(xmin::text,',' ORDER BY ctid)) FROM {table};" for table in tables))


def exercise(db, base):
    req, owner = clients(base, ('mapper',))
    uid = req('/user')['id']
    project = '/projects/9'
    view = project + '/views/64'
    bucket = view + '/buckets'
    first, second = map(int, query(db,
        'SELECT id FROM tasks WHERE project_id=9 ORDER BY id LIMIT 2').splitlines())
    task = f'/tasks/{first}'
    # Include legitimate fields and IDs in the wrong wire format, so a
    # handler cannot pass by hitting a missing task/other permission denial.
    bad = [
        ('POST', '/filters', {'title':'invalid', 'filters': []}),
        ('POST', project+'/views', {'title':'invalid','view_kind':'list','filter':[]}),
        ('POST', project+'/views', {'title':'invalid','view_kind':'kanban',
                                    'bucket_configuration':[{'title':'invalid','filter':[]}]}),
        ('POST', '/notes', ['unexpected', 'text', True, None]),
        ('POST', '/compass/spaces', ['unexpected']),
        ('POST', project+'/shares', ['unexpected', '', 1]),
        ('POST', project+'/duplicate', [0, False, None]),
        ('PUT', project+'/versions/schedule', [True]),
        ('POST', project+'/users', ['visitor', 1, None]),
        ('POST', project+'/teams', [1, 1, None]),
        ('POST', '/teams', ['unexpected', 'text', True]),
        ('POST', bucket, ['unexpected', 100, 4]),
        ('PUT', bucket+'/46', ['unexpected', 100, 4]),
        ('PUT', task+'/position', [64, 10.5]),
        ('POST', task+'/relations', [second, 'related']),
        ('POST', task+'/assignees', [uid]),
        ('PUT', task+'/assignees/bulk', [[{'id': uid}]]),
        ('PUT', task+'/assignees/bulk', {'assignees': [[uid]]}),
        ('POST', project+'/tasks', {'title':'invalid', 'buckets': [[64, 46]]}),
        ('POST', project+'/tasks/bulk', {'tasks': [['invalid']]}),
        ('POST', project+'/views', {'title':'invalid', 'view_kind':'kanban',
                                    'bucket_configuration': [['invalid', None]]}),
    ]
    failed = []
    before = snapshot(db)
    for method, path, body in bad:
        res = owner.request(method, base+'/v2'+path, json=body, timeout=15, allow_redirects=False)
        if res.status_code != 422:
            failed.append((method, path, res.status_code))
    after = snapshot(db)
    assert not failed, failed
    assert before == after, 'unexpected physical change in at least one table'
    # A positive control must write the same user/resource after rejection.
    req(task+'/assignees/bulk', {'assignees': [{'id': uid}]}, 'PUT', status=(200,201))
    assert query(db, f'SELECT count(*) FROM task_assignees WHERE task_id={first} AND user_id={uid}') == '1'
    assert snapshot(db) != before
    owner.close()
    print('PASS', len(bad), 'named bodies rejected, 17 tables unchanged, authorized bulk control', flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work:
        root = Path(work)
        archive = root/'reference.dump'
        digest = dump('reference', archive)
        for rust, stage in [(False, 'a'), (True, 'b')]:
            files = root/stage
            files.mkdir()
            with database(stage) as db:
                restore(db, archive, digest)
                with boot(rust, db, files) as base:
                    exercise(db, base)


if __name__ == '__main__':
    main()
