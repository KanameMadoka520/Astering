"""Large multi-parent trees, including anomalous legacy data in a disposable copy."""
from pathlib import Path
import tempfile
from time import monotonic

from restore import database, dump, new, old, out, psql, restore, verify_lab
from roundtrip import clients


def run():
    verify_lab()
    with tempfile.TemporaryDirectory() as temp, database('a') as db:
        work = Path(temp)
        store = work / 'files'
        store.mkdir()
        archive = work / 'base'
        restore(db, archive, dump('reference', archive))
        with old(db, store) as base:
            req, *_ = clients(base)
            project = req('/projects', dict(title='层级规模', parent_project_id=9), status=201)
            uid = req('/user')['id']
            pid = project['id']
        assert isinstance(pid,int) and isinstance(uid,int)
        out(*psql, db, '-c', f"""
            BEGIN;
            INSERT INTO tasks(project_id,title,description,created,updated,created_by_id,index,uid)
              SELECT {pid},'Node '||i,'',now(),now(),{uid},i,'lab-'||i FROM generate_series(1,1256) i;
            UPDATE tasks SET deleted_at=now() WHERE project_id={pid} AND index=1255;
            -- 1 and 2 are roots. 3..1252 are children of 1. 3 also belongs to 2.
            -- 1253 is a grandchild via two paths. 1254 leads into an old cycle.
            -- 1255 was deleted and must not hide 1256.
            WITH edges(a,b) AS (SELECT 1,i FROM generate_series(3,1252) i
                UNION ALL VALUES (2,3),(3,1253),(4,1253),(1253,1254),(1254,1253),(1,1255),(1255,1256))
            INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
              SELECT CASE WHEN dir THEN p.id ELSE c.id END, CASE WHEN dir THEN c.id ELSE p.id END,
                     CASE WHEN dir THEN 'subtask' ELSE 'parenttask' END, {uid}, now()
                FROM edges e JOIN tasks p ON p.index=e.a AND p.project_id={pid}
                JOIN tasks c ON c.index=e.b AND c.project_id={pid}
                CROSS JOIN (VALUES (true),(false)) x(dir);
            COMMIT;
        """)
        path = f'/projects/{pid}/tasks'
        # pg_restore doesn't populate fresh planner statistics. A large
        # fixture racing auto-analyze makes this a test of vacuum scheduling
        # instead of the two descendant implementations. Keep the 10s limit.
        out(*psql, db, '-c', 'ANALYZE tasks; ANALYZE task_relations;')
        for process in [old, new]:
            with process(db,store) as base:
                req, _, reader, _, stranger = clients(base)
                for page, size, expected in [(1,1,{1,*range(3,1255)}), (2,1,{2,3,1253,1254}),
                                              (3,1,{1256}), (1,2,set(range(1,1255)))]:
                    then = monotonic()
                    result = req(f'{path}?per_page={size}&page={page}&expand=subtasks&sort_by=id', who=reader)
                    rows = result['items']
                    assert result['total']==3 and result['total_pages']==(3+size-1)//size
                    assert len(rows)==len(expected) and {r['index'] for r in rows}==expected
                    assert rows[0]['index']==(1256 if page==3 else page)
                    print(process.__name__, 'roots',size,'page',page,'rows',len(rows),
                          'seconds',round(monotonic()-then,3),flush=True)
                req(path+'?expand=subtasks',who=stranger,status=403)


if __name__ == '__main__':
    run()
