"""Deny mismatched MCP bindings before network I/O on an isolated test DB."""
import json
import os
from pathlib import Path
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4
from preview import preview_root
from restore import ROOT, database, verify_lab, restore, dump
from traffic_http import candidate, sql
from roundtrip import clients

BASE = "https://billing.example.invalid:8443/api/agent/mcp.php"


def check(db, work, web):
    uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    assert uid > 0
    identity = str(uuid4())
    private = dict(user_id=uid, connection_id=identity, url=BASE, address=os.environ["LAB_PG"])
    settings = dict(MCP_PRIVATE_UPSTREAM=json.dumps(private))
    if web:
        settings["WEB_ROOT"] = str(web)
    with candidate(db, work, **settings) as base:
        req, owner, other = clients(base+"/api", ("mapper","reader"))
        path = "/user/settings/tcy-ai/mcp"
        test = base + "/api/v2" + path + "/test"
        permitted = dict(id=identity, url=BASE, name="Synthetic ledger", enabled=True,
                         transport="streamable_http", preset="custom", api_key=uuid4().hex)
        # No successful calls in this test. Only query combinations that
        # must be rejected before constructing a transport or sending data.
        for change in (dict(id="other"), dict(transport="sse"), dict(url=BASE+"/extra"),
                       dict(url=BASE.replace("/api/","/other/../api/")), dict(url=BASE.replace(":8443",":4443")), dict(url=BASE.replace(".invalid:",".invalid.:")), None):
            who, payload = (other, permitted) if change is None else (owner, permitted | change)
            res = who.post(test, json=payload, timeout=5)
            assert res.status_code == 403
            assert permitted["api_key"] not in res.text and private["address"] not in res.text
        print("PASS denied account, connection, SSE, subpath, port and host alias before MCP transport")
        assert not req(path).get("connections")
        if not web:
            return

        allowed = ("PATH","HOME","TMPDIR","LANG","ENGINE","BROWSER_PATH","LD_LIBRARY_PATH","XDG_DATA_DIRS",
                   "GIO_EXTRA_MODULES","GST_PLUGIN_PATH_1_0","__EGL_VENDOR_LIBRARY_DIRS","LIBGL_DRIVERS_PATH",
                   "LIBGL_ALWAYS_SOFTWARE","EGL_PLATFORM")
        env = {k:os.environ[k] for k in allowed if k in os.environ}
        env.update(LAB_ORIGIN=base)
        payload = json.dumps(dict(password=os.environ["LAB_LOGIN"], url=BASE, marker=permitted["api_key"]))
        sp.run(["node","tests/private-mcp.mjs"],cwd=ROOT/"web",env=env,input=payload.encode(),
               check=True,timeout=60)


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
        check(db,files,web)
