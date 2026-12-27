"""Reproduce the 10k task history query with stale estimates on temporary tables."""
import json
import re
import subprocess as sp
from restore import verify_lab, ROOT, psql

SETUP = """
BEGIN;
CREATE TEMP TABLE cmt(id serial primary key,task_id bigint,comment text);
CREATE INDEX cmt_task ON cmt(task_id);
CREATE TEMP TABLE tsk(id bigint primary key,project_id bigint);
CREATE INDEX tsk_proj ON tsk(project_id);
INSERT INTO tsk SELECT i,i%30 FROM generate_series(1,3400)i;
INSERT INTO cmt(task_id,comment) SELECT i,'reply' FROM generate_series(1,240)i;
INSERT INTO cmt(task_id,comment) VALUES (9,'<img secret>'), (4120,'test <IMG>'), (4160,'<img new>');
ANALYZE tsk;
ANALYZE cmt;
INSERT INTO tsk SELECT i,345 FROM generate_series(4001,14000)i;
SET LOCAL statement_timeout='15s';
"""
MORE = """
INSERT INTO cmt(task_id,comment) SELECT i,'<img a>' FROM generate_series(4001,14000)i;
ANALYZE cmt;
"""
BEFORE = """SELECT c.task_id,c.comment FROM task_comments c JOIN tasks t ON t.id=c.task_id
           WHERE t.project_id=$1 AND c.task_id=ANY($2) AND c.comment ILIKE '%<img%'"""


def loops(node):
    total = sum(loops(child) for child in node.get('Plans', []))
    return total + (node['Actual Loops'] if node.get('Relation Name') == 'cmt' else 0)


def exercise(raw, dense=False):
    query = raw.replace('task_comments', 'cmt').replace('tasks', 'tsk')
    # One task has since left the project, another was added after the snapshot.
    ids = [9] + list(range(4001, 4160)) + list(range(4161, 14001))
    query = query.replace('$1', '345').replace('$2', 'ARRAY['+','.join(map(str, ids))+']::bigint[]')
    sql = SETUP + (MORE if dense else '') + 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + query
    sql += ";SELECT count(*),count(*) FILTER(WHERE task_id=9 OR task_id=4160) FROM ("+query+") q;ROLLBACK;"
    text = sp.check_output([*psql, 'reference'], input=sql, text=True, timeout=40)
    plan, split = json.JSONDecoder().raw_decode(text)
    assert text[split:].strip() == ('10000|0' if dense else '1|0')
    return plan[0]['Execution Time'], loops(plan[0]['Plan'])


if __name__ == '__main__':
    verify_lab()
    code = (ROOT/'server/crates/app/src/versions/preview.rs').read_text()
    query = re.search(r'const IMAGE_COMMENTS:\s*&str\s*=\s*"([^"]+)"', code)[1]
    for label, statement in [('before', BEFORE), ('after', query), ('dense', query)]:
        elapsed, scans = exercise(statement, label == 'dense')
        print(label, elapsed, 'ms, comment scan loops', scans, flush=True)
        if label != 'before':
            assert scans == 1
