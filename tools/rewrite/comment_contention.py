"""A comment and a concurrent assignment must both survive an immediate .81 reread."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
from threading import Barrier

from assignee_contention import verify
from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients
from traffic_http import sql


def main():
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference', archive))
        tasks=[]
        tally = "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"
        with new(db,files) as base, ThreadPoolExecutor(max_workers=2) as pool:
            req, owner, reader, editor, _ = clients(base)
            viewer = req('/user', who=reader)['id']
            for i in range(48):
                tid = req('/projects/9/tasks', {'title':'任务交接'}, status=201)['id']
                tasks.append(tid)
                path = f'/tasks/{tid}'
                both = Barrier(2)
                def comment():
                    if i % 2:
                        both.wait(timeout=10)
                    return req(path+'/comments', {'comment': '交接记录'}, who=editor, status=201)
                def assign():
                    if i % 2:
                        both.wait(timeout=10)
                    return req(path+'/assignees', {'user_id': viewer}, who=owner, status=201)
                if i % 2:
                    first, second = pool.submit(comment), pool.submit(assign)
                    note, assigned = first.result(), second.result()
                else:
                    note, assigned = comment(), assign()
                assert assigned['user_id'] == viewer and note['comment'] == '交接记录'
        assert sql(db,tally)=='0'
        verify(db,tasks,viewer)
        with old(db,files) as base:
            req, _, reader, *_ = clients(base)
            for tid in tasks:
                path = f'/tasks/{tid}'
                assert [u['id'] for u in req(path+'/assignees', who=reader)['items']] == [viewer]
                assert [c['comment'] for c in req(path+'/comments', who=reader)['items']] == ['交接记录']
        verify(db,tasks,viewer)
        assert sql(db,tally)=='0'
        print('PASS 24 sequential + 24 concurrent comment and assignment pairs, no deadlocks,')
        print('     persisted comments, single subscriptions, notifications and assignments, .81 reread')


if __name__ == '__main__':
    main()
