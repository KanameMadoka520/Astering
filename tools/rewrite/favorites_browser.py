"""Record real UI operations against a fresh synthetic database and a loopback Rust process."""
import os
from pathlib import Path
import subprocess as sp
import tempfile

from restore import ROOT, database, verify_lab, new, dump, restore
from roundtrip import clients
from shared_records import replace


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
            req,*_=clients(base)
            row=req('/projects/9/tasks',dict(title='北极日记',is_favorite=True),status=201)
            path='/tasks/'+str(row['id'])
            for width in (1366,390,320):
                if not req(path)['is_favorite']:
                    req(path,replace('is_favorite',True),'PATCH')
                env = dict(os.environ, LAB_ORIGIN=base.removesuffix('/api'), WALK_OUTPUT=str(results), WIDTH=str(width))
                print('recording', results.name, flush=True)
                with (ROOT/'tools/rewrite/routes/favorites.mjs').open('rb') as script:
                    sp.run(['node','--input-type=module'],cwd=ROOT/'web',env=env,stdin=script,check=True,timeout=140)
                assert not req(path)['is_favorite']
            print("PASS removed on desktop and on 390 and 320 px phones",flush=True)


if __name__ == '__main__':
    main()
