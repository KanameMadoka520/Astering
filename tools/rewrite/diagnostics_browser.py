"""Synthetic account, reserved invalid DSN, local browser interception only."""
import os
from pathlib import Path
import tempfile
import subprocess as sp

from restore import ROOT, database, verify_lab, dump, restore
from traffic_http import candidate


def main():
    os.umask(0o077)
    verify_lab()
    folder=Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    web=Path(os.environ.get('A3_WEB',ROOT/'web/dist')).resolve(strict=True)
    assert web == ROOT/'web/dist' or web.is_relative_to(folder)
    assert (web/'.vite/manifest.json').is_file()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference', archive))
        for flag in ['false','true']:
            with candidate(db,files, WEB_ROOT=str(web), SENTRY_FRONTENDENABLED=flag,
                           SENTRY_FRONTENDDSN='https://sentinel@telemetry.example.invalid/11') as origin:
                env=dict(os.environ,LAB_ORIGIN=origin, REPORTING=flag)
                sp.run(['node','tests/diagnostics.mjs'],cwd=ROOT/'web',env=env,check=True,timeout=70)


if __name__=='__main__':
    main()
