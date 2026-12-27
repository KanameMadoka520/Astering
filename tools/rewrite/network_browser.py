"""One private download over browser-level throttling. No system network changes."""
import hashlib
import os
from pathlib import Path
import tempfile
import subprocess as sp

from restore import ROOT, database, verify_lab, new, session, dump, restore


def main():
    os.umask(0o077)
    verify_lab()
    folder=Path(os.environ['ASTERING_LAB_DIR']).resolve()
    out=Path(tempfile.mkdtemp(dir=folder,prefix='network-'))
    web=Path(os.environ.get('A3_WEB',ROOT/'web/dist'))
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference', archive))
        with new(db,files,web_root=web) as base:
            write=session(base,'mapper')
            # The existing credited wallpaper makes a sufficiently large,
            # well-formed file. The download must preserve it byte for byte.
            data=(ROOT/'web/src/art/scene-01.webp').read_bytes()
            item=write('/drive/files',files={'file':('private-survey.webp', data,'image/webp')}).json()
            env=dict(os.environ,LAB_ORIGIN=base.removesuffix('/api'),WALK_OUTPUT=str(out),
                     FILE_ID=str(item['file_id']),IMAGE_HASH=hashlib.sha256(data).hexdigest())
            print('browser evidence',out.name,flush=True)
            sp.run(['node','tests/slow-download.mjs'],cwd=ROOT/'web',env=env,check=True,timeout=140)


if __name__=='__main__':
    main()
