"""CORS, MCP, device isolation and .81 Unix transports on the private test lab."""
from contextlib import contextmanager
from datetime import datetime,timedelta,timezone
import http.client
import json
import os
from pathlib import Path
import socket
import stat
import subprocess as sp
from tempfile import TemporaryDirectory
import time
import requests
from restore import verify_lab,database,dump,restore,created,out,lab,compose
from traffic_http import BIN,login,sql,previous,candidate,config

LOCAL="http://localhost:27815"
ALLOWED="https://companion.example.test"
BROWSER={"CORS_ENABLE":"true","CORS_ORIGINS":"http://localhost:*, "+ALLOWED,"CORS_MAXAGE":"240"}
PROBE={"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"Authorization, Content-Type, If-Match"}

def request(base,path,code=200,*,origin=LOCAL,headers=None,data=None,method=None):
    with requests.Session() as client:
        client.trust_env=False
        fields={} if origin is None else {"Origin":origin}
        fields.update(headers or {})
        response=client.request(method or ("GET" if data is None else "POST"),base+path,headers=fields,json=data,
                               timeout=15,allow_redirects=False)
        if code is not None and response.status_code!=code:
            raise AssertionError((path,code,response.status_code))
        return response


def check_origin(r,expected):
    assert r.headers.get("Access-Control-Allow-Origin")==expected,(r.status_code,"unexpected origin")
    if expected is not None:
        assert r.headers.get("Access-Control-Allow-Credentials")=="true"
        assert "origin" in r.headers["Vary"].lower()


def browsers(db,files):
    for service in (previous,candidate):
        legacy=service is previous
        with service(db,files,**({} if legacy else BROWSER)) as base:
            check_origin(request(base,"/api/v2/info"),LOCAL)
            check_origin(request(base,"/api/v1/info",origin="https://other.invalid"),None)
            pre=request(base,"/api/v2/tasks",204,method="OPTIONS",headers=PROBE)
            check_origin(pre,LOCAL)
            if not legacy:
                assert pre.headers["Access-Control-Max-Age"]=="240"
                assert "if-match" in pre.headers["Access-Control-Allow-Headers"].lower()
                check_origin(request(base,"/api/v2/info",origin=ALLOWED),ALLOWED)
                for origin in ("null","http://localhost:3000@evil.test","https://companion.example.test/","https://companion.example.test.:443"):
                    check_origin(request(base,"/api/v2/info",origin=origin),None)
                for bad in [{"Access-Control-Request-Headers":"Cookie"},{"Access-Control-Request-Headers":"X-Forwarded-For"},
                            {"Access-Control-Request-Method":"CONNECT"}]:
                    check_origin(request(base,"/api/v2/tasks",403,method="OPTIONS",headers={**PROBE,**bad}),None)
                check_origin(request(base,"/api/v2/user/account-sessions/switch",403,method="OPTIONS",headers=PROBE),None)
            check_origin(request(base,"/dav/",401,method="OPTIONS",headers=PROBE),None)
            request(base,"/api/v2/user/account-sessions",403,headers={"X-Astering-Account-Intent":"manage"})
            print("PASS",service.__name__,"credentialed CORS, preflight, DAV challenge and same-origin accounts")

            owner=login(base)
            minted=request(base,"/api/v2/tokens",201,origin=lab["ORIGIN"],headers={"Authorization":"Bearer "+owner},
               data={"title":"Access lab","permissions":{"mcp":["access"]},
                     "expires_at":(datetime.now(timezone.utc)+timedelta(days=1)).isoformat()}).json()
            def rpc(origin,expected,site="cross-site"):
                headers={"Authorization":"Bearer "+minted["token"],"Accept":"application/json, text/event-stream"}
                if site: headers["Sec-Fetch-Site"]=site
                return request(base,"/api/v2/mcp",expected,origin=origin,headers=headers,
                    data={"jsonrpc":"2.0","id":1,"method":"ping","params":{}})
            check_origin(rpc(LOCAL,200),LOCAL)
            rpc("https://other.invalid",403)
            rpc(None,200,None)
            if not legacy:
                rpc(None,403)
                rpc("http://localhost:45@evil.test",403)
                check_origin(rpc(ALLOWED,200),ALLOWED)
            print("PASS",service.__name__,"MCP trusted browser and native access with an explicit MCP key")
    with candidate(db,files) as base:
        check_origin(request(base,"/api/v2/info"),None)
    with candidate(db,files,**{**BROWSER,"CORS_ENABLE":"false"}) as base:
        check_origin(request(base,"/api/v2/info",origin=ALLOWED),None)
    print("PASS no implicit development port and disabled cross-origin opt-out")


def send(path,method,url,payload=None,headers=None,code=200):
    connection=http.client.HTTPConnection("localhost",timeout=8)
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as local:
        local.settimeout(8)
        local.connect(str(path))
        connection.sock=local
        connection.request(method,url,body=None if payload is None else json.dumps(payload),
            headers={"Content-Type":"application/json",**(headers or {})})
        response=connection.getresponse()
        assert response.status==code,(url,response.status,code)
        data=response.read()
        return json.loads(data) if data and url!="/health" else None


@contextmanager
def unix_service(db,folder,legacy=False):
    assert db in created
    name=folder/"api.sock"
    name.unlink(missing_ok=True)
    if legacy:
        os.chown(folder,1000,1000)
        container=out(*compose,"run","--rm","--pull","never","--no-deps","-d",
            "-v",str(folder)+":/test","-e","ASTERING_FILES_BASEPATH=/test",
            "-e","ASTERING_DATABASE_DATABASE="+db,"-e","ASTERING_SERVICE_UNIXSOCKET=/test/api.sock",
            "-e","ASTERING_SERVICE_UNIXSOCKETMODE=432","-e","ASTERING_SERVICE_IPEXTRACTIONMETHOD=xff",
            "-e","ASTERING_SERVICE_TRUSTEDPROXIES=127.0.0.1/32","baseline")
    else:
        env=config(db,folder)
        yaml=folder/"edge.yml"
        yaml.write_text("""service:
  unixsocket: api.sock
  unixsocketmode: 0o660
  ipextractionmethod: xff
  trustedproxies: 127.0.0.1/32
cors:
  origins:
    - http://localhost:*
    - https://companion.example.test
""")
        proc=sp.Popen([BIN,"web","--config",yaml],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    try:
        for _ in range(80):
            if name.exists() and stat.S_ISSOCK(name.stat().st_mode):
                break
            if not legacy and proc.poll() is not None:
                raise RuntimeError("Unix startup refused")
            time.sleep(.15)
        else:
            raise TimeoutError("Unix listener startup")
        assert stat.S_IMODE(name.stat().st_mode)==0o660,stat.S_IMODE(name.stat().st_mode)
        if not legacy:
            host,port=env["ASTERING_SERVICE_INTERFACE"].split(":")
            with socket.socket() as test:
                assert test.connect_ex((host,int(port)))!=0
        send(name,"GET","/health")
        yield name
    finally:
        if legacy:
            sp.run(["docker","stop","-t","10",container],check=True,stdout=sp.DEVNULL)
        else:
            proc.terminate()
            proc.wait(timeout=12)
            assert not name.exists()


def listeners(db,folder):
    def issue(path,marker):
        token=send(path,"POST","/api/v2/login",{"username":"mapper","password":os.environ["LAB_LOGIN"]},
            {"X-Forwarded-For":"203.0.113.8","User-Agent":marker})["token"]
        assert sql(db,f"SELECT ip_address FROM sessions WHERE device_info='{marker}'")=="203.0.113.8"
        return {"Authorization":"Bearer "+token}
    with unix_service(db,folder,True) as socket81:
        old=issue(socket81,"unix-old")
    with unix_service(db,folder) as socket3:
        assert send(socket3,"GET","/api/v2/user",headers=old)["username"]=="mapper"
        new=issue(socket3,"unix-new")
        env=config(db,folder,SERVICE_UNIXSOCKET=str(socket3))
        probe=sp.run([BIN,"web"],env=env,capture_output=True,timeout=8)
        assert probe.returncode!=0
        send(socket3,"GET","/health")
        print("PASS Unix-only listener, private published mode, explicit proxy, duplicate bind refused")
    with unix_service(db,folder,True) as rollback:
        assert send(rollback,"GET","/api/v2/user",headers=new)["username"]=="mapper"
    print("PASS .81 and Rust issue interoperable Unix logins; graceful shutdown unlinks candidate socket")
    target=folder/"must-survive"
    target.write_bytes(b"fixture")
    link=folder/"link"
    link.symlink_to(target)
    for path in (target,link):
        reject=sp.run([BIN,"web"],env=config(db,folder,SERVICE_UNIXSOCKET=str(path)),capture_output=True,timeout=8)
        assert reject.returncode!=0 and target.read_bytes()==b"fixture" and link.is_symlink()
    for extra in ({"CORS_ORIGINS":"*"},{"CORS_ORIGINS":"https://*.test"},
            {"CORS_MAXAGE":"invalid"},{"SERVICE_UNIXSOCKETMODE":"0o660"},
            {"SERVICE_UNIXSOCKET":str(folder/"open.sock"),"SERVICE_UNIXSOCKETMODE":"0o666"}):
        probe=sp.run([BIN,"doctor"],env=config(db,folder,**extra),capture_output=True,timeout=10)
        assert probe.returncode!=0
    print("PASS existing file and symlink preserved, unsafe settings fail diagnostics")


@contextmanager
def browser_origin():
    from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
    from threading import Thread
    class Page(BaseHTTPRequestHandler):
        def log_message(self,*_): pass
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type","text/html")
            self.end_headers()
            self.wfile.write(b"<!doctype html><title>Lab</title>")
    with ThreadingHTTPServer(("127.0.0.1",0),Page) as local:
        worker=Thread(target=local.serve_forever,daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{local.server_port}"
        finally:
            local.shutdown()
            worker.join(timeout=3)


def browser(db,files,trusted,other):
    from restore import ROOT
    env=config(db,files)
    api="http://"+env["ASTERING_SERVICE_INTERFACE"]
    static=files.parent/"dist"
    static.mkdir()
    (static/"index.html").write_text("<!doctype html><title>Lab</title>")
    env.update(ASTERING_SERVICE_PUBLICURL=api+"/",ASTERING_CORS_ORIGINS=trusted,ASTERING_WEB_ROOT=str(static))
    proc=sp.Popen([BIN],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    try:
        lab["wait_for_service"](api+"/api")
        sample={"api":api,"trusted":trusted,"other":other,"password":os.environ["LAB_LOGIN"]}
        child={k:os.environ[k] for k in ("PATH","HOME","TMPDIR","LANG","BROWSER_PATH","PLAYWRIGHT_BROWSERS_PATH","LD_LIBRARY_PATH",
               "XDG_DATA_DIRS","GIO_EXTRA_MODULES","GST_PLUGIN_PATH_1_0","__EGL_VENDOR_LIBRARY_DIRS",
               "LIBGL_DRIVERS_PATH","LIBGL_ALWAYS_SOFTWARE","EGL_PLATFORM") if k in os.environ}
        sp.run(["node","tests/edge.mjs"],cwd=ROOT/"web",env=child,input=json.dumps(sample),
            text=True,check=True,timeout=150)
    finally:
        proc.terminate()
        proc.wait(timeout=12)


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root=Path(work)
        path=root/"state.pgdump"
        restore(db,path,dump("reference",path))
        files=root/"files"
        files.mkdir()
        if os.environ.get("ASTERING_EDGE_BROWSER")=="1":
            with browser_origin() as trusted,browser_origin() as other:
                browser(db,files,trusted,other)
        else:
            browsers(db,files)
            listeners(db,files)
