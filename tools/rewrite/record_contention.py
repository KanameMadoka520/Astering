"""Race shared labels and comment reactions against removal on two Rust nodes.

All requests use normal user sessions. Only disposable .81 test copies are
written. Inspect the database for hidden orphans, then read via .81 again.
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier

from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients
from traffic_http import sql


def compete(pool, first, second):
    ready = Barrier(2)

    def call(op):
        ready.wait(timeout=10)
        return op()

    a, b = [pool.submit(call, op) for op in (first, second)]
    return a.result(), b.result()


def verify(db, tags, comments, tasks):
    def group(values):
        assert len(values)==16 and all(type(i) is int and i>0 for i in values)
        return ','.join(map(str,values))

    assert sql(db,f"""SELECT
        (SELECT count(*) FROM labels WHERE id IN ({group(tags)})),
        (SELECT count(*) FROM label_tasks WHERE label_id IN ({group(tags)})),
        (SELECT count(*) FROM task_comments WHERE id IN ({group(comments)})),
        (SELECT count(*) FROM reactions WHERE entity_id IN ({group(comments)}) AND entity_kind=1),
        (SELECT count(*) FROM reactions WHERE entity_id IN ({group(tasks)}) AND entity_kind=0),
        (SELECT deadlocks FROM pg_stat_database WHERE datname=current_database())
        """) == '0|0|0|0|16|0'


def main():
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        restore(db,root/'dump',dump('reference',root/'dump'))
        tasks, tags, comments = [], [], []
        with new(db,files) as left, new(db,files) as right, ThreadPoolExecutor(max_workers=2) as pool:
            req, _, reader, *_ = clients(left)
            peer, _, _, editor, _ = clients(right)
            for i in range(16):
                tid = req('/projects/9/tasks',dict(title='并行校对'),status=201)['id']
                task = f'/tasks/{tid}'
                tasks.append(tid)
                tag = req('/labels',dict(title='临时勘测'),status=201)['id']
                tags.append(tag)
                def attach():
                    if i%2:
                        return peer(task+'/labels/bulk',dict(labels=[dict(id=tag)]),'PUT',status=(200,404))
                    return peer(task+'/labels',dict(label_id=tag),status=(201,404))
                compete(pool,lambda:req('/labels/'+str(tag),method='DELETE',status=204),attach)
                assert req(task+'/labels',who=reader)['items']==[]
                req('/labels/'+str(tag),status=(403,404))
                cid=req(task+'/comments',dict(comment='角色交接'),status=201)['id']
                comments.append(cid)
                post=task+'/comments/'+str(cid)
                value=dict(value='🌟')
                if i%2:
                    peer('/comments/'+str(cid)+'/reactions',value,who=editor,status=201)
                compete(pool,lambda:req(post,method='DELETE',status=204),
                        lambda:peer('/comments/'+str(cid)+'/reactions',value,who=editor,status=(201,404)))
                req(post,who=reader,status=404)
                compete(pool,lambda:req(task+'/reactions',value,status=201),
                        lambda:peer(task+'/reactions',value,status=201))
                assert [u['username'] for u in req(task+'/reactions',who=reader)['🌟']]==['mapper']
        verify(db,tags,comments,tasks)
        with old(db,files) as base:
            req, _, reader, *_ = clients(base)
            for tid in tasks:
                task = f'/tasks/{tid}'
                assert not req(task+'/comments',who=reader)['items']
                assert not req(task+'/labels',who=reader)['items']
                assert [u['username'] for u in req(task+'/reactions',who=reader)['🌟']]==['mapper']
        verify(db,tags,comments,tasks)
        print('PASS 48 cross-process races. No hidden orphans, duplicate reactions or deadlocks. Verified by .81.')


if __name__ == '__main__':
    main()
