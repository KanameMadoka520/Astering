"""Private lab: cache invalidation for site branding and browser fallbacks."""
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
import requests
from preview import preview_root
from restore import verify_lab, database, restore, dump, ROOT
from traffic_http import BIN, candidate, config


def browser(base,case):
    allowed=("PATH","HOME","TMPDIR","LANG","ENGINE","BROWSER_PATH","LD_LIBRARY_PATH","XDG_DATA_DIRS",
             "GIO_EXTRA_MODULES","GST_PLUGIN_PATH_1_0","__EGL_VENDOR_LIBRARY_DIRS","LIBGL_DRIVERS_PATH",
             "LIBGL_ALWAYS_SOFTWARE","EGL_PLATFORM")
    env={k:os.environ[k] for k in allowed if k in os.environ}
    sp.run(["node","tests/brand.mjs"],cwd=ROOT/"web",env={**env,"LAB_ORIGIN":base,"BRAND":case},check=True,timeout=60)


def rehearse(db,folder,variant):
    web=folder/"web"
    state=folder/"files"
    state.mkdir()
    original=preview_root(variant)
    shutil.copytree(original,web,copy_function=os.link)
    for tone in ["light","dark"]:
        destination=web/"assets"/f"brand-{tone}.svg"
        assert not destination.exists()
        shutil.copyfile(ROOT/"web/src/art/astering.svg",destination)
    for bad in ["javascript:x","about:blank","http://test.test/icon","https://u:pass@test.test/logo",
                "/foo/..//wrong","data:image/svg+xml,test","//somewhere.test/logo","/\\site"]:
        status=sp.run([BIN,"doctor"],env=config(db,state,SERVICE_CUSTOMLOGOURLDARK=bad),
                      timeout=10,capture_output=True)
        assert status.returncode!=0 and bad not in status.stderr.decode()
    original_bytes=(original/"index.html").read_bytes()
    options={"WEB_ROOT":str(web)}
    with requests.Session() as client:
        client.trust_env=False
        with candidate(db,state,**options) as base:
            plain=client.get(base+"/",timeout=8)
            assert plain.status_code==200 and plain.content==original_bytes
            browser(base,"off")
        options.update(SERVICE_CUSTOMLOGOURL="/assets/brand-light.svg?a=1&b=2",
                       SERVICE_CUSTOMLOGOURLDARK="/assets/brand-dark.svg")
        with candidate(db,state,**options) as base:
            path=base+"/login"
            r=client.get(path,headers={"If-Modified-Since":plain.headers["Last-Modified"]},timeout=8)
            assert r.status_code==200 and r.headers["Cache-Control"]=="no-cache"
            assert b'a=1&amp;b=2' in r.content and b'astering-logo-dark' in r.content
            tag=r.headers["ETag"]
            head=client.head(path,timeout=8)
            assert head.headers["ETag"]==tag and head.content==b""
            request={"If-None-Match":tag}
            assert client.get(path,headers=request,timeout=8).status_code==304
            browser(base,"both")
        options.update(SERVICE_CUSTOMLOGOURLDARK="",SERVICE_CUSTOMLOGOURL="/assets/brand-absent.svg")
        with candidate(db,state,**options) as base:
            changed=client.get(base+"/",headers=request,timeout=8)
            assert changed.status_code==200 and changed.headers["ETag"]!=tag
            browser(base,"fallback")
        with candidate(db,state,WEB_ROOT=str(web)) as base:
            clean=client.get(base+"/",headers={"If-None-Match":changed.headers["ETag"]},timeout=8)
            assert clean.status_code==200 and clean.content==original_bytes
    print("PASS URL and scheme validation, escaped attributes, HEAD and cache revalidation on add/change/remove")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db,TemporaryDirectory(dir=os.environ["ASTERING_LAB_DIR"]) as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        rehearse(db,root,sys.argv[1])
