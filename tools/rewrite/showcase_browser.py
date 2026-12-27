"""Edit a .81 publication with nil contact days in a real browser, then read it back in .81."""
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
import os
import subprocess
from restore import ROOT, database, dump, restore, new, old, verify_lab
from roundtrip import clients
from showcase_contract import page


def main():
    os.umask(0o077)
    verify_lab()
    lab=Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    web=Path(os.environ['SHOWCASE_WEB']).resolve(strict=True)
    out=mkdtemp(prefix='publication-',dir=lab)
    print(out,flush=True)
    with TemporaryDirectory() as work,database('a') as db:
        archive=Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        files=Path(work)/'files'
        files.mkdir()
        with old(db,files) as base:
            req,_=clients(base,('mapper',))
            before=req('/showcase/publish',dict(slug='mini-page',days=7,end_hour=21,format='markdown'))
            assert before['published']['weekdays'] is None
        with new(db,files,web_root=web) as base:
            env={k:os.environ[k] for k in ('PATH','HOME','LANG','PLAYWRIGHT_BROWSERS_PATH','LAB_LOGIN') if k in os.environ}
            if (lab/'wk-browser').is_file():
                env['WEBKIT_EXECUTABLE']=str(lab/'wk-browser')
            for k in ('LD_LIBRARY_PATH','XDG_DATA_DIRS','GIO_EXTRA_MODULES','GST_PLUGIN_PATH_1_0',
                      '__EGL_VENDOR_LIBRARY_DIRS','LIBGL_DRIVERS_PATH','LIBGL_ALWAYS_SOFTWARE',
                      'EGL_PLATFORM','GIO_USE_PROXY_RESOLVER','GSETTINGS_BACKEND'):
                if k in os.environ:
                    env['BROWSER_'+k]=os.environ[k]
            env.update(BASE=base.removesuffix('/api'),OUT=out)
            src=(Path(__file__).parent/'showcase/contact.mjs').read_bytes()
            subprocess.run(['node','--input-type=module'],input=src,cwd=ROOT/'web',env=env,check=True)
            assert page(base)['free']==[]
        with old(db,files) as base:
            req,_=clients(base,('mapper',))
            state=req('/showcase/settings')
            assert state['published']['weekdays'] is None and state['draft']['weekdays']==[]
            assert state['draft']['title'].startswith('PRIVATE')
            assert page(base)['free']==[]


if __name__=='__main__':
    main()
