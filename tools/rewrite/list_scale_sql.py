"""Measure the list's flat selection and grouped root/descendant SQL on a clone."""

import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from list_scale_http import fixtures
from restore import database, dump, out, psql, restore, verify_lab


def read(db, query):
    result = subprocess.run([*psql, db, '-c', f"BEGIN READ ONLY; SET LOCAL statement_timeout='40s'; {query}; ROLLBACK;"],
                            capture_output=True, text=True, timeout=50)
    if result.returncode and 'canceling statement due to statement timeout' in result.stderr:
        return None
    result.check_returncode()
    return result.stdout.strip()


def nodes(node):
    keys = ('Node Type', 'Join Type', 'Subplan Name', 'Relation Name', 'Index Name',
            'CTE Name', 'Plan Rows', 'Actual Rows', 'Actual Loops')
    result = {key: node[key] for key in keys if key in node}
    if node.get('Plans'):
        result['children'] = [nodes(child) for child in node['Plans']]
    return result


def summarize(plan):
    node = plan['Plan']
    return {
        'planningMs': plan.get('Planning Time'), 'executionMs': plan.get('Execution Time'),
        'topNode': node['Node Type'], 'cost': node['Total Cost'], 'estimatedRows': node['Plan Rows'],
        'sharedHitBlocks': node.get('Shared Hit Blocks'), 'sharedReadBlocks': node.get('Shared Read Blocks'),
        'jitFunctions': plan.get('JIT', {}).get('Functions'), 'nodes': nodes(node),
    }


def stats(db):
    rows = read(db, """SELECT json_agg(json_build_object('table', c.relname, 'estimates', c.reltuples,
        'analyzed', s.last_analyze IS NOT NULL, 'autoanalyzed', s.last_autoanalyze IS NOT NULL) ORDER BY c.relname)
        FROM pg_stat_user_tables s JOIN pg_class c ON c.oid=s.relid
        WHERE c.relname IN ('tasks','task_positions','task_relations')""")
    return json.loads(rows)


def explain(db, code, stage, kind, query, *, plans_only=False):
    initial = summarize(json.loads(read(db, 'EXPLAIN (FORMAT JSON) ' + query))[0])
    print(json.dumps({'project': code, 'stage': stage, 'mode': kind, 'estimate': initial}), flush=True)
    if plans_only:
        return False
    result = read(db, 'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' + query)
    outcome = summarize(json.loads(result)[0]) if result is not None else {'timeoutMs': 40000}
    print(json.dumps({'project': code, 'stage': stage, 'mode': kind, **outcome, 'stats': stats(db)}), flush=True)
    return result is not None


def measure(db, code, project, stage, *, plans_only=False):
    view = int(read(db, f"SELECT id FROM project_views WHERE project_id={project} AND view_kind=0"))
    flat = f"""FROM tasks t LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id={view}
        WHERE t.deleted_at IS NULL AND t.project_id=ANY(ARRAY[{project}]::bigint[]) AND t.done=false"""
    matching = f'WITH matching AS (SELECT t.id {flat})'
    previous_roots = """, roots AS (
        SELECT m.id FROM matching m WHERE NOT EXISTS (
            SELECT 1 FROM task_relations edge JOIN matching parent ON parent.id=edge.other_task_id
            WHERE edge.task_id=m.id AND edge.relation_kind='parenttask'
        ))"""
    current_roots = """, roots AS (
        SELECT id FROM matching
        EXCEPT
        SELECT edge.task_id FROM task_relations edge
        WHERE edge.relation_kind='parenttask'
          AND edge.other_task_id IN (SELECT id FROM matching)
    )"""
    roots = f"""SELECT t.id FROM roots r JOIN tasks t ON t.id=r.id
        LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id={view}
        ORDER BY pos.position ASC,t.id LIMIT 50 OFFSET 0"""
    output = ' SELECT count(*), ARRAY(' + roots + ') FROM roots'
    previous = matching + previous_roots + output
    grouped = matching + current_roots + output
    explain(db, code, stage, 'previous grouped count and roots', previous,
            plans_only=plans_only or stage == 'restored')
    grouped_completed = explain(db, code, stage, 'current grouped count and roots', grouped, plans_only=plans_only)
    if plans_only:
        return
    explain(db, code, stage, 'flat count', 'SELECT count(*) ' + flat)
    explain(db, code, stage, 'flat page', 'SELECT t.id ' + flat + ' ORDER BY pos.position ASC,t.id LIMIT 50 OFFSET 0')
    if not grouped_completed or stage == 'restored':
        return
    result = read(db, grouped)
    assert result is not None and result == read(db, previous), 'root count or order changed'
    root_list = result.split('|')[-1]
    root_ids = [int(value) for value in root_list.strip('{}').split(',')]
    recursive = f"""WITH RECURSIVE visible(id) AS (
        SELECT unnest(ARRAY[{','.join(map(str, root_ids))}]::bigint[])
        UNION
        SELECT child.id FROM visible v JOIN task_relations e ON e.task_id=v.id
        JOIN tasks child ON child.id=e.other_task_id WHERE e.relation_kind='subtask'
        AND child.deleted_at IS NULL AND child.project_id=ANY(
            ARRAY(SELECT id FROM projects WHERE identifier IN ('SEA','LINE','ICE','ATLAS'))
        )
    ) SELECT e.task_id,e.other_task_id FROM task_relations e
    JOIN visible parent ON parent.id=e.task_id JOIN visible child ON child.id=e.other_task_id
    WHERE e.relation_kind='subtask' ORDER BY e.id"""
    explain(db, code, stage, 'grouped descendants', recursive)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--plans-only', action='store_true', help='compare estimated root plans without executing them')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    with TemporaryDirectory() as work, database('a') as db:
        archive = Path(work) / 'reference.dump'
        restore(db, archive, dump('reference', archive), analyze=False)
        projects = fixtures(db)
        print(json.dumps({'stage': 'restored', 'stats': stats(db)}), flush=True)
        measure(db, 'ATLAS', projects['ATLAS']['project'], 'restored', plans_only=args.plans_only)
        out(*psql, db, '-c', "SET statement_timeout='40s'; ANALYZE tasks, task_positions, task_relations;")
        print(json.dumps({'stage': 'analyzed', 'stats': stats(db)}), flush=True)
        for code, values in projects.items():
            measure(db, code, values['project'], 'analyzed', plans_only=args.plans_only)


if __name__ == '__main__':
    main()
