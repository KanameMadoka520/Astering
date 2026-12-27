"""A .81 tab and a Svelte tab observing expired access to the same login."""
import os
from pathlib import Path
import selectors
import socket
import subprocess as sp
from tempfile import TemporaryDirectory

from bridge_assets import build,old_endpoint,verify
from browser_cutover import HOME,serve
from restore import ROOT,database,verify_lab,dump,old,new,restore
from traffic_http import sql


def step(node,stage):
    node.stdin.write((stage+"\n").encode())
    node.stdin.flush()
    with selectors.DefaultSelector() as selector:
        selector.register(node.stdout,selectors.EVENT_READ)
        assert selector.select(75),stage
    status=node.stdout.readline().strip()
    if not status==b"ok":
        location=status.decode("ascii",errors="ignore")
        assert location.replace("-","").isalpha() and len(location)<=40,stage
        raise AssertionError(f"{stage} did not complete {location}")
    print("PASS",stage,flush=True)


def exercise(root,work,web,db):
    files=work/"files"
    files.mkdir()
    pg=work/"base.sql"
    restore(db,pg,dump("reference",pg))
    assert set(build(work,web,old_endpoint()))==verify(work)
    allow=("PATH","HOME","TMPDIR","PLAYWRIGHT_BROWSERS_PATH","LD_LIBRARY_PATH","XDG_RUNTIME_DIR",
            "XDG_DATA_DIRS","GIO_EXTRA_MODULES","GST_PLUGIN_PATH_1_0","__EGL_VENDOR_LIBRARY_DIRS",
            "LIBGL_DRIVERS_PATH","LIBGL_ALWAYS_SOFTWARE","EGL_PLATFORM","GIO_USE_PROXY_RESOLVER","GSETTINGS_BACKEND")
    env={k:os.environ[k] for k in allow if k in os.environ}
    engine=os.environ.get("ENGINE","chromium")
    env.update(LAB_ORIGIN=HOME,ENGINE=engine,LAB_LOGIN=os.environ["LAB_LOGIN"])
    if engine=="webkit" and (root/"wk-browser").is_file():
        env["BROWSER_PATH"]=str(root/"wk-browser")
    node=sp.Popen(["node","tests/expired.mjs"],cwd=ROOT/"web",env=env,
        stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.DEVNULL)
    try:
        with socket.socket() as test:
            test.bind(("127.0.0.1",0))
            port=test.getsockname()[1]
        assert port!=13456
        with serve(work,f"http://127.0.0.1:{port}/api"):
            with old(db,files) as base,serve(work,base,port):
                step(node,"original")
            # Four simultaneous .81 tabs open additional legacy sockets against
            # the same login bucket. Use a second cold start for the last SID.
            with old(db,files) as base,serve(work,base,port):
                step(node,"original-expiring")
            with new(db,files,web_root=web) as base,serve(work,base,port):
                step(node,"unavailable")
                step(node,"active")
                step(node,"startup")
                # Only this disposable SID is beyond its original lifetime.
                assert sql(db,"UPDATE sessions SET last_active=now()-interval '45 days' WHERE device_info='AsteringExpiry' RETURNING 1")=="1"
                step(node,"expired")
                # A pending deletion is reversible. It is not a disabled account.
                assert sql(db,"UPDATE users SET deletion_scheduled_at=now()+interval '60 hours' WHERE username='mapper' RETURNING 1")=="1"
                step(node,"pending")
                assert sql(db,"SELECT COUNT(1) FROM users WHERE username='mapper' AND deletion_scheduled_at IS NULL")=="1"
                # Simulate this isolated account being disabled by the
                # previous service, with the old session row still present.
                sql(db,"UPDATE users SET status=2 WHERE username='mapper'")
                step(node,"disabled")
        assert node.wait(timeout=12)==0
    finally:
        if node.poll() is None:
            node.terminate()
            node.wait(timeout=12)


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    root=Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web=Path(os.environ.get("A3_WEB",ROOT/"web/dist")).resolve(strict=True)
    assert web==ROOT/"web/dist" or web.is_relative_to(root)
    assert (web/".vite/manifest.json").is_file()
    with socket.socket() as test:
        assert test.connect_ex(("127.0.0.1",13456))!=0
    with TemporaryDirectory(dir=root) as work,database("b") as db:
        exercise(root,Path(work),web,db)
