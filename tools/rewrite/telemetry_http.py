"""Log disclosure and .81 Prometheus wire checks. Use disposable fixtures only."""
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import secrets
import subprocess as sp
from tempfile import TemporaryDirectory
import requests

from restore import verify_lab, database, dump, restore, created, out, lab, compose
from traffic_http import BIN, candidate, config, login, request, sql

ROUTE="/api/v1/metrics"
AUTH=("collector-"+secrets.token_hex(4), secrets.token_hex(26))
ENV={"METRICS_ENABLED":"true","METRICS_USERNAME":AUTH[0],"METRICS_PASSWORD":AUTH[1]}
COUNTS=("project_count","user_count","task_count","team_count","files_count","attachments_count")


@contextmanager
def legacy(db):
    assert db in created
    # Short-lived credentials via env, never print the command or response.
    env=dict(os.environ)
    args=[]
    for field,value in {**ENV,"DATABASE_DATABASE":db}.items():
        key="ASTERING_"+field
        env[key]=value
        args.extend(["-e",key])
    container=sp.check_output([*compose,"run","--rm","--pull","never","--no-deps","-d",*args,
                               "baseline"],text=True,env=env).strip()
    try:
        base=f'http://{lab["address"](container)}:3456'
        lab["wait_for_service"](base+"/api")
        yield base
    finally:
        sp.run(["docker","stop","-t","10",container],check=True,stdout=sp.DEVNULL)


def read(base):
    response=request(base,ROUTE,basic=AUTH)
    assert response.headers["Content-Type"].startswith("text/plain")
    return {entry.split()[0]:int(float(entry.split()[1])) for entry in response.text.splitlines()
            if entry.startswith(("vikunja_","astering_","go_sql_"))}


def old(db):
    with legacy(db) as base:
        request(base,ROUTE,401)
        result=read(base)
        assert all("vikunja_"+key in result for key in COUNTS)
        assert 'go_sql_open_connections{db_name="postgres"}' in result
        print("PASS .81 basic metrics, aggregate and PostgreSQL label names")
        return result


def compare(db,path,reference):
    with candidate(db,path) as base:
        request(base,ROUTE,404)
        request(base,"/debug/pprof/",404)
        request(base,"/api/v2/metrics",404)
    print("PASS metrics and profiling endpoints absent by default")
    for extra in [{"METRICS_ENABLED":"true"},{**ENV,"METRICS_USERNAME":""},
                  {"METRICS_PPROF":"1"},{"LOG_HTTP":"unsupported"},
                  {"LOG_LEVEL":"unknown"},{"LOG_FORMAT":"html"}]:
        env=config(db,path,**extra)
        status=sp.run([BIN,"doctor"],env=env,capture_output=True,timeout=10)
        assert status.returncode!=0
        assert all(s.encode() not in status.stdout+status.stderr for s in AUTH)
    print("PASS no anonymous metrics mode, invalid switches rejected without credentials")

    with candidate(db,path,**ENV,RATELIMIT_BASICAUTHLIMIT="3") as base:
        response=request(base,ROUTE,401)
        assert "Basic" in response.headers["WWW-Authenticate"]
        assert "no-store" in response.headers["Cache-Control"]
        request(base,ROUTE,401,token=login(base))
        with ThreadPoolExecutor(max_workers=2) as pool:
            result=list(pool.map(read,[base]*6))
        assert all(t["vikunja_"+n]==reference["vikunja_"+n] for n in COUNTS for t in result)
        assert all(key in result[0] for key in reference if key.startswith("go_sql_") and not key.endswith("_total{db_name=\"postgres\"}"))
        assert result[0]["vikunja_active_users"]==0 and result[0]["vikunja_active_link_shares"]==0
        for _ in range(3):
            request(base,ROUTE,401,basic=("invalid","proof"))
        request(base,ROUTE,429,basic=AUTH)
    print("PASS share no login authority, successful scrapes refund admission, failed budget enforced")

    sentinel="PRIVATE"+secrets.token_hex(14)
    logs=path.parent/"logs"
    options={**ENV,"LOG_FORMAT":"structured","LOG_PATH":str(logs),
             "LOG_LEVEL":"INFO","LOG_DATABASELEVEL":"DEBUG","LOG_MAILLEVEL":"DEBUG",
             "LOG_EVENTSLEVEL":"DEBUG","LOG_HTTPLEVEL":"INFO"}
    options.update({"LOG_"+name:"file" for name in ("HTTP","STANDARD","DATABASE","MAIL","EVENTS")})
    with candidate(db,path,**options) as base:
        token=login(base)
        editor=request(base,"/api/v2/login",data={"username":"editor","password":os.environ["LAB_LOGIN"]}).json()["token"]
        for credential in (token,editor,editor):
            request(base,"/api/v2/user",token=credential)
        project=request(base,"/api/v2/projects",201,data={"title":sentinel},token=token).json()["id"]
        direct=f"/api/v2/projects/{project}"
        share=request(base,direct+"/shares",201,data={"permission":0},token=token).json()["hash"]
        bearer=request(base,f"/api/v2/shares/{share}/auth",method="POST").json()["token"]
        request(base,direct,token=bearer)
        with requests.Session() as client:
            client.trust_env=False
            response=client.get(base+"/api/v2/"+sentinel+"?q="+sentinel,headers={
                "User-Agent":sentinel, "Cookie":sentinel, "Authorization":"Bearer "+sentinel},timeout=5)
            assert response.status_code==404
        after=read(base)
        assert after["vikunja_active_users"]==2, (after["vikunja_active_users"],after["vikunja_active_link_shares"])
        assert after["vikunja_active_link_shares"]==1
        assert after["vikunja_project_count"]==reference["vikunja_project_count"]+1
        request(base,"/api/v2/projects",201,data={"title":"second"},token=token)
        assert read(base)["vikunja_project_count"]==after["vikunja_project_count"]
        assert after['astering_http_responses_total{class="4xx"}']>=1
        print("PASS authenticated users and shares counted separately, 30-second table count cache")
    assert set(f.stem for f in logs.glob("*.log"))=={"standard","http","database","mail","events"}
    assert all(f.stat().st_mode&0o077==0 for f in logs.iterdir())
    all_logs="".join(f.read_text() for f in logs.iterdir())
    for item in (sentinel,token,editor,share,bearer,os.environ["LAB_LOGIN"],os.environ["LAB_SECRET"],
                 *AUTH,b64encode(":".join(AUTH).encode()).decode(),"Authorization","postgres://",
                 "SELECT ","INSERT ","UPDATE ","/opt/"):
        assert item not in all_logs
    http=[json.loads(line) for line in (logs/"http.log").read_text().splitlines()]
    assert all("elapsed_us" in row and row["component"]=="http" for row in http)
    assert any("/shares/{" in row["route"] for row in http)
    assert any(row["status"]==404 for row in http)
    queries=[json.loads(line) for line in (logs/"database.log").read_text().splitlines()]
    assert queries and all("elapsed_us" in row and row["component"]=="database" for row in queries)
    print("PASS private files and structured channels, no secrets, request values, user agents or SQL text")

    quiet=path.parent/"quiet"
    with candidate(db,path,**{**options,"LOG_ENABLED":"false","LOG_PATH":str(quiet)}) as base:
        request(base,"/api/v2/info")
    assert not quiet.exists()
    with candidate(db,path,**{**options,"LOG_PATH":str(quiet),"LOG_HTTPLEVEL":"ERROR","LOG_FORMAT":"text"}) as base:
        request(base,ROUTE,401)
        request(base,"/api/v2/info")
    assert not (quiet/"http.log").read_bytes()
    assert "Astering API ready" in (quiet/"standard.log").read_text()
    print("PASS master off and severity filters, text mode and startup diagnostic")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db,TemporaryDirectory() as work:
        path=Path(work)/"state"
        restore(db,path,dump("reference",path))
        files=path.parent/"files"
        files.mkdir()
        compare(db,files,old(db))
