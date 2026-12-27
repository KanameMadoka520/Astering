"""Measure full .81, full Rust and negotiated Rust responses against the same private corpus."""
import gzip
import requests
import json
import os
from pathlib import Path
import statistics
import subprocess as sp
import tempfile
import time

from drive_scale import fixtures
from postgres_versions import database, baseline, candidate, BINARY
from restore import verify_lab, lab

KEY = 'x-astering-drive-index'
SAMPLES = 20


def connection(base):
    login={'username':'mapper','password':os.environ['LAB_LOGIN']}
    auth=lab['call'](base,'/v2/login',data=login).json()['token']
    def fetch(uri,**headers):
        with requests.Session() as s:
            s.trust_env=False
            h={**headers, 'Authorization':'Bearer '+auth, 'Origin':lab['ORIGIN']}
            with s.get(base+'/v2'+uri,headers=h,timeout=12,allow_redirects=False,stream=True) as response:
                assert response.status_code==200
                payload=response.raw.read(decode_content=False)
                encoding=response.headers.get('Content-Encoding','identity')
                assert encoding in ('identity','gzip')
                body=gzip.decompress(payload) if encoding=='gzip' else payload
                return response.headers, len(payload),body
    return fetch


def record(client, sql, label, query, tag=None):
    uri = '/drive/files?' + query
    headers = {'Accept-Encoding':'gzip'}
    if tag:
        headers[KEY] = tag
    client(uri, **headers)
    # This function is restricted to the throwaway PostgreSQL service below.
    sql('SELECT pg_stat_statements_reset();')
    times = []
    sizes = []
    for _ in range(SAMPLES):
        start = time.monotonic_ns()
        response, size, body = client(uri, **headers)
        times.append((time.monotonic_ns()-start)/1e6)
        sizes.append(size)
        assert (response.get(KEY) == 'unchanged') == bool(tag)
        assert json.loads(body)['total'] == (1999 if 'category' in query else 6001)
    # Per-request server activity, excluding the two measurement commands. The
    # PG tmpfs block counts are not physical disk read or I/O latency figures.
    metrics = sql("""SELECT sum(calls), sum(rows), sum(shared_blks_hit), sum(shared_blks_read),
                 sum(temp_blks_written), round(sum(total_exec_time)::numeric,2)
              FROM pg_stat_statements
             WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
               AND query NOT LIKE '%pg_stat_statements%';""")
    stats = {k: round(float(n)/SAMPLES, 3) for k,n in zip(
        ['sql_calls','rows','shared_hits','shared_reads','temp_writes','db_ms'], metrics.split('|'),strict=True)}
    assert 0 < stats['sql_calls'] and min(sizes) > 0, (stats, sizes)
    print(json.dumps(dict(server=label, query=query, median=round(statistics.median(times),2),
                          p95=round(sorted(times)[18],2), body_bytes=statistics.median(sizes),
                          encoding=response.get('Content-Encoding','identity'),
                          decoded=len(body), **stats), ensure_ascii=False), flush=True)


def run():
    verify_lab()
    with database('18',statistics=True) as (ip,sql), tempfile.TemporaryDirectory() as work:
        files=Path(work)/'files'
        files.mkdir()
        with baseline(ip,files):
            assert sql('SELECT count(*) FROM migration;')=='169'
        env={'DATABASE_URL':f"postgres://lab:{os.environ['LAB_PASSWORD']}@{ip}:5432/synthetic",
             'ASTERING_SERVICE_SECRET':os.environ['LAB_SECRET'],
             'ASTERING_SERVICE_PUBLICURL':'http://127.0.0.1:13456/',
             'ASTERING_FILES_BASEPATH':str(files)}
        for name in ('mapper','visitor'):
            sp.run([BINARY,'user','create','-u',name,'-e',name+'@example.test','--password-stdin'],
                   env=env, input=os.environ['LAB_LOGIN']+'\n', text=True, check=True, stdout=sp.DEVNULL)
        fixtures(sql,files)
        sql('CREATE EXTENSION pg_stat_statements;')
        queries=['page=1','page=101','category=地形&page=20']
        with baseline(ip,files) as base:
            client=connection(base)
            for q in queries:
                record(client,sql,'.81',q)
        with candidate(env) as base:
            client=connection(base)
            tag=client('/drive/files',**{KEY:'accept','Accept-Encoding':'gzip'})[0][KEY]
            for q in queries:
                record(client,sql,'3-full',q)
                record(client,sql,'3-reused',q,tag)


if __name__=='__main__':
    os.umask(0o077)
    run()
