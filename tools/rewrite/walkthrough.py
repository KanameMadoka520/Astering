"""Record real UI operations against a fresh synthetic database and a loopback Rust process."""
import os
from pathlib import Path
import subprocess as sp
import tempfile

from restore import ROOT, database, verify_lab, new, out, psql, dump, restore


def main():
    os.umask(0o077)
    verify_lab()
    folder = Path(os.environ['ASTERING_LAB_DIR']).resolve() / 'walkthrough'
    folder.mkdir(exist_ok=True, mode=0o700)
    assert folder.resolve() == folder
    results = Path(tempfile.mkdtemp(dir=folder))
    web = Path(os.environ.get('A3_WEB',ROOT/'web/dist'))
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'dump'
        restore(db, archive, dump('reference', archive))
        with new(db,files,web_root=web) as base:
            env = dict(os.environ, LAB_ORIGIN=base.removesuffix('/api'), WALK_OUTPUT=str(results))
            print('recording', results.name, flush=True)
            with (ROOT/'tools/rewrite/routes/walkthrough.mjs').open('rb') as script:
                sp.run(['node','--input-type=module'],cwd=ROOT/'web',env=env,stdin=script,check=True,timeout=140)
            assert out(*psql,db,'-c',"""SELECT count(DISTINCT t.title) FROM tasks t JOIN task_buckets b ON b.task_id=t.id
              JOIN project_views v ON b.project_view_id=v.id AND t.project_id=v.project_id
              WHERE t.project_id=9 AND t.title IN ('复核沿岸观测点坐标','核对海岸剖面标记')
              AND b.project_view_id=64 AND b.bucket_id=v.done_bucket_id AND t.done""") == '2'
            print('PASS both cards persisted, in the configured completion lane.',flush=True)


if __name__ == '__main__':
    main()
