"""Model stale estimates immediately after a large import, using temporary relations only."""
import json
import re
import subprocess as sp

from restore import verify_lab, ROOT, psql

setup="""
BEGIN;
CREATE TEMP TABLE ob (LIKE project_version_objects INCLUDING INDEXES);
CREATE TEMP TABLE en (LIKE project_version_entities INCLUDING INDEXES);
INSERT INTO ob SELECT i,i%38,md5(i::text),'gzip',400,decode(repeat('00',400),'hex') FROM generate_series(1,798) i;
INSERT INTO en SELECT i,i%210,'task',i::text,1,md5(i::text),'title' FROM generate_series(1,3216) i;
ANALYZE ob;
ANALYZE en;
INSERT INTO ob SELECT i,18712,md5(i::text),'gzip',400,decode(repeat('00',400),'hex') FROM generate_series(50001,100008) i;
INSERT INTO en SELECT i,1000+i/50001,'task',i::text,i%50008+50001,md5((i%50008+50001)::text),'title' FROM generate_series(50001,200024) i;
SET LOCAL statement_timeout = '15s';
"""
previous="""SELECT e.kind,e.entity_id,coalesce(e.title,'') title,e.hash,o.payload,o.content_bytes
    FROM project_version_entities e LEFT JOIN project_version_objects o ON
    o.id=e.object_id AND o.project_id=$1 AND o.hash=e.hash AND o.encoding='gzip' AND o.content_bytes BETWEEN 1 AND 268435456
    WHERE e.version_id=$2"""


def measure(query,limit):
    # Keep the application query intact, substituting only the fixture tables and bind values.
    query=query.replace('project_version_entities','en').replace('project_version_objects','ob')
    query=query.replace('$1','18712').replace('$2','1002')
    sql=setup+'\nEXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+query+f' LIMIT {limit};\nROLLBACK;'
    result=sp.check_output([*psql,'reference'],input=sql,text=True,timeout=45)
    return json.loads(result)[0]


def removed(plan):
    return sum(removed(child) for child in plan.get('Plans',[])) + (
        plan.get('Rows Removed by Join Filter',0)*plan.get('Actual Loops',0))


if __name__=='__main__':
    verify_lab()
    code=(ROOT/'server/crates/app/src/versions/snapshot.rs').read_text()
    query=re.search(r'const OBJECTS:\s*&str\s*=\s*"([^"]+)"',code)[1]
    for name,q,limit in [('before',previous,300),('after',query,300),('full',query,50001)]:
        result=measure(q,limit)
        assert result['Plan']['Actual Rows']==limit
        wasted=removed(result['Plan'])
        print(name,limit,'rows',result['Execution Time'],'ms, removed by join filter',wasted,flush=True)
        if name!='before':
            assert wasted==0
