"""Verify avatar URL policy, opt-in and SID behaviour on a disposable DB."""
from pathlib import Path
import os
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
import requests
from restore import ROOT, database, verify_lab, dump, restore
from traffic_http import BIN, candidate, config
from roundtrip import clients
from preview import preview_root


def browser(base, enabled):
    allowed=("PATH","HOME","TMPDIR","LANG","ENGINE","BROWSER_PATH","LD_LIBRARY_PATH","XDG_DATA_DIRS",
             "GIO_EXTRA_MODULES","GST_PLUGIN_PATH_1_0","__EGL_VENDOR_LIBRARY_DIRS","LIBGL_DRIVERS_PATH",
             "LIBGL_ALWAYS_SOFTWARE","EGL_PLATFORM")
    env={k:os.environ[k] for k in allowed if k in os.environ}
    env.update(LAB_ORIGIN=base, EXPECTED=enabled)
    sp.run(["node","tests/gravatar.mjs"],cwd=ROOT/"web",env=env,input=os.environ["LAB_LOGIN"].encode(),
           check=True,timeout=60)


def test(db,path,web):
    for value in ("http://example.test/","https://user:pass@example.test","https://[::1]:3333",
                  "data:abc","https://example.test/?x=1"):
        env=config(db,path,AVATAR_GRAVATARBASEURL=value)
        status=sp.run([BIN],env=env,capture_output=True,timeout=8)
        assert status.returncode!=0 and value not in status.stderr.decode()
    print("PASS invalid Gravatar bases rejected before HTTP startup")
    with requests.Session() as anonymous:
        anonymous.trust_env=False
        for enabled in ("off","enabled"):
            settings={"WEB_ROOT":str(web)} if web else {}
            if enabled=="enabled":
                # Restricted to localhost resolution. The checked transport
                # refuses loopback before opening a connection.
                settings.update(AVATAR_NETWORK="1", AVATAR_GRAVATARBASEURL="https://localhost")
            with candidate(db,path,**settings) as base:
                req,owner,reader=clients(base+"/api",("mapper","reader"))
                provider="/user/settings/avatar/provider"
                before=req(provider)["avatar_provider"]
                url=base+"/api/v2/avatar/mapper?size=48"
                assert anonymous.get(url,timeout=8).status_code==401
                try:
                    req(provider,{"avatar_provider":"gravatar"},method="PUT")
                    r=reader.get(url,timeout=8)
                    assert r.status_code==200 and r.headers["Content-Type"].startswith("image/svg+xml")
                    assert r.headers["X-Astering-Gravatar"]==enabled
                    assert "private" in r.headers["Cache-Control"] and "no-cache" in r.headers["Cache-Control"]
                    assert b"@example.test" not in r.content and b"<svg" in r.content
                    tag={"If-None-Match":r.headers["ETag"]}
                    assert owner.get(url,headers=tag,timeout=8).status_code==304
                    assert anonymous.get(url,headers=tag,timeout=8).status_code==401
                    req(provider,{"avatar_provider":"initials"},method="PUT")
                    assert owner.get(url,headers=tag,timeout=8).status_code==200
                    print("PASS",enabled,"local fallback, credentials, revalidation and provider switch")
                    if web:
                        browser(base,enabled)
                finally:
                    req(provider,{"avatar_provider":before or "default"},method="PUT")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    web=preview_root(sys.argv[1]) if len(sys.argv)>1 else None
    with database("a") as db, TemporaryDirectory() as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        files=root/"files"
        files.mkdir()
        test(db,files,web)
