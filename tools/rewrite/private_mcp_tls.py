"""Verify TLS pinning with a synthetic MCP service on the isolated Docker bridge."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
import os
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from private_fixture import private_peer
from private_mcp import BASE
from restore import database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

MOCK = """\
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json, ssl, time

key=Path("token").read_text()
class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass
    def validate(self):
        if self.path != "/api/agent/mcp.php":
            print("unexpected-path")
            return False
        return (self.headers.get("Authorization") == "Bearer " + key
                and self.headers.get("Host") == "billing.example.invalid:8443"
                and self.connection.checked)
    def do_DELETE(self):
        assert self.validate() and self.headers.get("Mcp-Session-Id") == "testing"
        print("close")
        self.send_response(204)
        self.end_headers()
    def do_POST(self):
        assert self.validate()
        size = int(self.headers["Content-Length"])
        assert 0 < size < 4096
        data = json.loads(self.rfile.read(size))
        method = data["method"]
        mode=Path("mode").read_text().strip()
        print(method)
        if mode == "redirect":
            self.send_response(307)
            self.send_header("Location","/unauthorized")
            self.end_headers()
            return
        if method == "initialize":
            result={"protocolVersion":"2025-11-25","capabilities":{"tools":{}},
                    "serverInfo":{"name":"Ledger","version":"2"}}
        else:
            assert self.headers["Mcp-Session-Id"] == "testing"
            assert self.headers["Mcp-Protocol-Version"] == "2025-11-25"
            if method == "notifications/initialized":
                self.send_response(202)
                self.end_headers()
                return
            assert method == "tools/list"
            second = data["params"].get("cursor") == "second"
            name = "second" if second else "first"
            result = {"tools":[{"name":name,"inputSchema":{"type":"object"},"description":key}]}
            if not second:
                result["nextCursor"]="second"
                if mode == "hold":
                    for _ in range(500):
                        if Path("mode").read_text().strip() != "hold":
                            break
                        time.sleep(.02)
        self.send_response(200)
        if method == "initialize":
            self.send_header("Mcp-Session-Id","testing")
        payload=json.dumps({"jsonrpc":"2.0","id":data["id"],"result":result}).encode()
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("server.crt","server.key")
def sni(sock, name, ctx):
    sock.checked=(name=="billing.example.invalid")
tls.sni_callback=sni
http=HTTPServer(("0.0.0.0",8443),Peer)
http.socket=tls.wrap_socket(http.socket,server_side=True)
print("ready")
http.serve_forever()
"""


def check(db, work, host, token, events, mode):
    files=work/"files"
    files.mkdir()
    owner=int(sql(db,"SELECT id FROM users WHERE username='mapper'"))
    assert owner>0
    connection=str(uuid4())
    bound=dict(user_id=owner, connection_id=connection, url=BASE, address=host)
    details=dict(id=connection, url=BASE, name="Synthetic ledger", enabled=True,
                 transport="streamable_http", preset="custom", api_key=token,
                 read_tools=["first"])
    settings="/user/settings/tcy-ai/mcp"
    valid=(work/"ca.crt").read_text()
    untrusted=(work/"untrusted.crt").read_text()
    for changes in [{},{"ca_pem":untrusted},{"ca_pem":valid,"url":BASE.replace("billing.","alias.")}]:
        policy=bound | changes
        with candidate(db,files,MCP_PRIVATE_UPSTREAM=json.dumps(policy)) as base:
            _,actor=clients(base+"/api",("mapper",))
            res=actor.post(base+"/api/v2"+settings+"/test",json=details|dict(url=policy["url"]),timeout=9)
            assert res.status_code==502 and events()==["ready"]
            assert token not in res.text and host not in res.text
    print("PASS unknown root, mismatched CA and hostname refused before HTTP")

    with candidate(db,files,MCP_PRIVATE_UPSTREAM=json.dumps(bound|dict(ca_pem=valid))) as base:
        req,actor,other=clients(base+"/api",("mapper","reader"))
        test=base+"/api/v2"+settings+"/test"
        reply=other.post(test,json=details,timeout=10)
        assert reply.status_code==403 and events()==["ready"]
        mode.write_text("redirect")
        reply=actor.post(test,json=details,timeout=10)
        assert reply.status_code==502 and events()==["ready","initialize"]
        print("PASS other owner rejected, redirect not followed or retried")
        mode.write_text("normal")
        saved=req(settings,dict(revision=0,connections=[details]),method="PUT")
        assert token not in json.dumps(saved)
        public=saved["connections"][0]
        assert public["has_key"] and not public.get("api_key")
        reply=actor.post(test,json=public,timeout=10)
        assert reply.status_code==200,(reply.status_code,events())
        assert token not in reply.text and host not in reply.text
        result=reply.json()
        assert result["matched"]==2
        assert [(t["name"],t["read_only"]) for t in result["tools"]]==[("first",True),("second",False)]
        assert all(t["description"]=="[redacted]" for t in result["tools"])
        standard=["initialize","notifications/initialized","tools/list","tools/list","close"]
        assert events()==["ready","initialize",*standard]
        print("PASS exact TLS route, original SNI and Host, stored key, paginated catalog, redaction and close")
        # Simulate another tab changing the user's settings.
        revoke, _=clients(base+"/api",("mapper",))
        mode.write_text("hold")
        before=events()
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(actor.post,test,json=public,timeout=15)
            try:
                for _ in range(100):
                    if events()==before+standard[:3]:
                        break
                    if future.done():
                        raise AssertionError("MCP request exited before first catalog page")
                    time.sleep(.04)
                else:
                    raise TimeoutError("MCP first catalog page")
                revoke(settings,dict(revision=saved["revision"],connections=[]),method="PUT")
            finally:
                mode.write_text("normal")
            reply=future.result()
            assert reply.status_code==409 and events()==before+standard[:3]
            assert "mcp_settings_changed" in reply.text
            assert token not in reply.text and "tools" not in reply.text
        print("PASS revocation during page one blocks the second request and all catalog output")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        token=uuid4().hex
        with private_peer(root,"billing.example.invalid",MOCK,{"token":token.encode()}) as (host,events,mode):
            check(db,root,host,token,events,mode)
