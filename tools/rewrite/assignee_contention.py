"""Concurrent duplicate assignments must serialize with exactly one visible effect."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
from threading import Barrier

import requests
from restore import database, dump, new, old, out, psql, restore, verify_lab
from roundtrip import clients


def add(auth, target, uid, start):
    with requests.Session() as session:
        session.trust_env = False
        session.headers['Authorization'] = auth
        start.wait(timeout=10)
        response = session.post(target, json={'user_id': uid}, timeout=15)
        assert response.status_code in (201, 400), response.status_code
        if response.status_code == 400:
            assert response.json()['code'] == 4021
        else:
            assert response.json()['user_id'] == uid
        return response.status_code


def verify(db, tasks, uid):
    assert tasks and all(isinstance(t,int) and t>0 for t in [*tasks,uid])
    result = out(*psql, db, '-c', f"""
        WITH sample AS (SELECT unnest(ARRAY[{','.join(map(str,tasks))}]::bigint[]) AS task)
        SELECT
          (SELECT count(*) FROM task_assignees a WHERE a.task_id=s.task AND a.user_id={uid}),
          (SELECT count(*) FROM subscriptions f WHERE f.entity_type=3 AND f.user_id={uid}
              AND f.entity_id=s.task AND NOT f.muted),
          (SELECT count(*) FROM notifications n WHERE n.notifiable_id={uid} AND n.name='task.assigned'
              AND (n.notification::jsonb->'task'->>'id')::bigint=s.task
              AND (n.notification::jsonb->'assignee'->>'id')::bigint={uid})
        FROM sample s ORDER BY s.task""")
    assert result.splitlines() == ['1|1|1']*len(tasks), result


def main():
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference', archive))
        tasks=[]
        with new(db,files) as base, ThreadPoolExecutor(max_workers=8) as pool:
            req,owner,reader,editor,visitor=clients(base)
            viewer=req('/user',who=reader)['id']
            for _ in range(12):
                task=req('/projects/9/tasks',dict(title='并行指派'),status=201)['id']
                tasks.append(task)
                target=base+f'/v2/tasks/{task}/assignees'
                bar=Barrier(8)
                jobs=[pool.submit(add,s.headers['Authorization'],target,viewer,bar) for s in (owner,editor)*4]
                assert sorted(f.result() for f in jobs)==[201]+[400]*7
                req(f'/tasks/{task}/assignees',who=visitor,status=(403,404))
        verify(db,tasks,viewer)
        with old(db,files) as base:
            req,_,reader,_,_=clients(base)
            for task in tasks:
                assert [u['id'] for u in req(f'/tasks/{task}/assignees',who=reader)['items']]==[viewer]
        verify(db,tasks,viewer)
        print('PASS 96 simultaneous attempts in 12 groups, 12 inserts, 84 duplicate rejections,')
        print('     12 subscriptions and 12 task notifications, .81 reread and unchanged effects')


if __name__ == '__main__':
    main()
