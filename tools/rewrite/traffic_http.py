"""Assert .81-compatible accounting on ephemeral DBs and an internal Redis only."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import runpy
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time
import secrets
import requests
from restore import (verify_lab,database,dump,restore,created,psql,out,lab,compose,ROOT)

BIN=ROOT/"server/target"/os.environ.get("ASTERING_TEST_PROFILE","debug")/"astering"
realtime=runpy.run_path(str(ROOT/"server/crates/app/src/realtime/interop.py"))
Peer,upgrade=realtime["Peer"],realtime["http_upgrade"]
BAD=("mapper","failed-guess")
DIRECT={"RATELIMIT_NOAUTHLIMIT":"2","RATELIMIT_TOKENREFRESHLIMIT":"3","RATELIMIT_BASICAUTHLIMIT":"2"}
PROXY={"SERVICE_IPEXTRACTIONMETHOD":"xff","SERVICE_TRUSTEDPROXIES":"127.0.0.1/32,10.0.0.8/32"}
ADDR=("198.51.100.40","198.51.100.41","198.51.100.42")

def sql(db,q):
    assert db in created
    return out(*psql,db,"-c",q)


def config(db,folder,**settings):
    assert db in created
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        listen=f"127.0.0.1:{sock.getsockname()[1]}"
    env={"DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
         "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
         "ASTERING_SERVICE_PUBLICURL":lab["ORIGIN"]+"/",
         "ASTERING_SERVICE_INTERFACE":listen,
         "ASTERING_FILES_BASEPATH":str(folder)}
    env.update({"ASTERING_"+k:v for k,v in settings.items()})
    return env


@contextmanager
def candidate(db,folder,**settings):
    env=config(db,folder,**settings)
    proc=sp.Popen([BIN],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    try:
        base=f"http://{env['ASTERING_SERVICE_INTERFACE']}"
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("Rust refused traffic configuration")
            try:
                request(base,"/health")
                break
            except requests.ConnectionError:
                time.sleep(.1)
        else:
            raise TimeoutError("Rust startup timed out")
        yield base
    finally:
        proc.terminate()
        proc.wait(timeout=12)


@contextmanager
def previous(db,folder):
    assert db in created
    os.chown(folder,1000,1000)
    options=[arg for k,v in DIRECT.items() for arg in ("-e","ASTERING_"+k+"="+v)]
    container=out(*compose,"run","--rm","--pull","never","--no-deps","-d",
                  "-v",str(folder)+":/test","-e","ASTERING_FILES_BASEPATH=/test",
                  "-e","ASTERING_DATABASE_DATABASE="+db,*options,"baseline")
    try:
        base=f'http://{lab["address"](container)}:3456'
        lab["wait_for_service"](base+"/api")
        yield base
    finally:
        sp.run(["docker","stop","-t","10",container],check=True,stdout=sp.DEVNULL)


def request(base,path,code=200,*,ip="",real="",token=None,data=None,method=None,basic=None,identity=""):
    headers={"Origin":lab["ORIGIN"]}
    if ip: headers["X-Forwarded-For"]=ip
    if real: headers["X-Real-IP"]=real
    if token: headers["Authorization"]="Bearer "+token
    if identity: headers["User-Agent"]=identity
    with requests.Session() as client:
        client.trust_env=False
        value=client.request(method or ("GET" if data is None else "POST"),base+path,
            auth=basic,headers=headers,json=data,timeout=12,allow_redirects=False)
        if code is not None and value.status_code!=code:
            raise AssertionError((path,code,value.status_code))
        if value.status_code==429:
            assert 0<int(value.headers["Retry-After"])<=61
        return value


def login(base,code=200,version=2,**options):
    r=request(base,f"/api/v{version}/login",code,
         data={"username":"mapper","password":os.environ["LAB_LOGIN"]},**options)
    return r.json()["token"] if code==200 else r


def floors(base,legacy):
    for ip,version in zip(ADDR[:2],(1,2)):
        login(base,ip=ip,real=ip,version=version)
    denied=login(base,429,ip=ADDR[2],real=ADDR[2])
    assert denied.headers["X-RateLimit-Limit"]=="2"
    assert denied.headers["X-RateLimit-Remaining"]=="0"
    for index in range(4):
        r=request(base,f"/api/v{1+index%2}/user/token/refresh",None,data={})
        if index<3:
            assert r.status_code in (400,401),r.status_code
        else:
            assert r.status_code==429
    for _ in range(3):
        request(base,"/api/v2/info")
    if legacy:
        request(base,"/api/v2/ws",429)
    else:
        # Distinct reservations: prior to migration 0004 connection retries
        # neither consume login attempts nor receive an anonymous reservation.
        for _ in range(3):
            assert upgrade(base+"/api","/v2/ws",lab["ORIGIN"])==503


def avoid_boundary():
    remaining=60-time.time()%60
    if remaining<8:
        time.sleep(remaining+.1)


def basic(base):
    for _ in range(3):
        request(base,"/dav/",401,method="OPTIONS")
    avoid_boundary()
    for _ in range(4):
        r=request(base,"/dav/",None,method="OPTIONS",basic=("mapper",os.environ["LAB_LOGIN"]))
        assert r.status_code in (200,204),r.status_code
    request(base,"/dav/",401,method="OPTIONS",basic=BAD)
    request(base,"/feeds/notifications.atom",401,basic=BAD)
    request(base,"/api/v2/notifications.atom",429,basic=BAD)


def local(db,folder):
    for service in (previous,candidate):
        with service(db,folder,**({} if service is previous else DIRECT)) as base:
            floors(base,service is previous)
            print("PASS",service.__name__,"v1/v2 credential, refresh and WS limits with untrusted direct headers")
            basic(base)
            print("PASS",service.__name__,"DAV/Atom Basic window, challenge and successful auth refunds")
    marker="traffic-"+secrets.token_hex(4)
    with candidate(db,folder,**PROXY,RATELIMIT_NOAUTHLIMIT="1") as base:
        token=login(base,ip=f"{ADDR[0]},10.0.0.8",identity=marker)
        assert sql(db,f"SELECT ip_address FROM sessions WHERE device_info='{marker}'")==ADDR[0]
        login(base,429,ip=f"{ADDR[2]},{ADDR[0]},10.0.0.8")
        login(base,ip=ADDR[1])
        login(base,ip="invalid")
        login(base,429,ip=f"{ADDR[2]},invalid")
    with candidate(db,folder,SERVICE_IPEXTRACTIONMETHOD="realip",SERVICE_TRUSTEDPROXIES="127.0.0.1/32",RATELIMIT_NOAUTHLIMIT="1") as base:
        login(base,ip=ADDR[0],real=ADDR[2])
        login(base,429,ip=ADDR[1],real=ADDR[2])
        login(base,real=ADDR[0])
    print("PASS explicit right-to-left trusted chain, direct fallback, durable session IP and X-Real-IP")
    with candidate(db,folder,**PROXY,RATELIMIT_ENABLED="true",RATELIMIT_LIMIT="2",RATELIMIT_PERIOD="30") as base:
        for i in [0,1]:
            response=request(base,"/api/v2/user",ip=ADDR[i],token=token)
            assert int(response.headers["X-RateLimit-Remaining"])==1-i
        request(base,"/api/v1/user",429,ip=ADDR[2],token=token)
        for i in range(3):
            request(base,"/api/v2/info",429 if i==2 else 200,ip=ADDR[0])
        request(base,"/api/v1/info",ip=ADDR[1])
        request(base,"/health",ip=ADDR[0])
    with candidate(db,folder,**PROXY,RATELIMIT_ENABLED="true",RATELIMIT_KIND="ip",RATELIMIT_LIMIT="1") as base:
        request(base,"/api/v2/user",ip=ADDR[0],token=token)
        request(base,"/api/v2/info",429,ip=ADDR[0])
        request(base,"/api/v2/user",ip=ADDR[1],token=token)
    print("PASS identity budget across IPs, separate guest window, IP mode and unaffected readiness")


@contextmanager
def redis_fixture(folder):
    password=secrets.token_hex(24)
    file=folder/"redis.conf"
    file.write_text('save ""\nappendonly no\nrequirepass '+password+'\n')
    file.chmod(0o444)
    container=out("docker","run","--pull","never","--rm","-d","--network",lab["NETWORK"],
        "--memory=96m","--tmpfs","/data:size=16m","--user","redis",
        "-v",str(file)+":/redis.conf:ro","redis:7.4.12-alpine","redis-server","/redis.conf")
    try:
        opts={"REDIS_ENABLED":"true","REDIS_DB":"4","REDIS_HOST":lab["address"](container)+":6379",
            "REDIS_PASSWORD":password,"RATELIMIT_STORE":"keyvalue","KEYVALUE_TYPE":"redis"}
        def redis(*args,db=4):
            return sp.check_output(["docker","exec","-e","REDISCLI_AUTH",container,"redis-cli","-n",str(db),*args],
                env={**os.environ,"REDISCLI_AUTH":password},text=True).strip()
        for _ in range(60):
            try:
                if redis("ping")=="PONG":
                    break
            except sp.CalledProcessError:
                pass
            time.sleep(.1)
        else:
            raise RuntimeError("isolated Redis unavailable")
        yield opts,redis
    finally:
        sp.run(["docker","stop","-t","5",container],stdout=sp.DEVNULL,check=True)
        file.unlink(missing_ok=True)


def ordinary_sockets(first,second,redis=None):
    avoid_boundary()
    path="/api/v2/user/account-sessions"
    for host,status in ((first,403),(second,403),(first,429),(second,429)):
        request(host,path,status)
    print("PASS device directory charged independently", "Redis" if redis else "memory")
    token=login(first)
    for service in (first,second,first,second):
        with Peer(service+"/api/v2/ws") as peer:
            peer.auth(token)
            # Same-SID auth renews without spending a second connection.
            peer.auth(token)
    with Peer(first+"/api/v1/ws") as peer:
        peer.send(action="auth",token="invalid")
        assert peer.receive()=={"error":"invalid_token"}
    with Peer(second+"/api/v2/ws"):
        pass
    for service in (first,second):
        assert upgrade(service+"/api","/v2/ws",lab["ORIGIN"])==429
    # Incomplete connections cannot block passwords, and burning through the
    # login allowance cannot let a source upgrade more sockets.
    login(second)
    login(first,429)
    if redis:
        socket=redis("keys","astering:limits:v1:socket:*",db=3)
        pending=redis("keys","astering:limits:v1:handshake:*",db=3)
        assert redis("hget",socket,"hits",db=3)=="4"
        assert redis("hget",pending,"hits",db=3)=="2"
    print("PASS independent WS, pending reservation, v1/v2 user admission, malformed and idle auth, login unaffected", "Redis" if redis else "memory")


def shared(db,folder):
    with redis_fixture(folder) as (opts,redis):
        def probe(settings,code,online=True):
            checked=sp.run([BIN,"doctor",*(["--probe-services"] if online else [])],env=config(db,folder,**settings),
                timeout=20,capture_output=True)
            assert (checked.returncode==0)==(code==0),("diagnostics",checked.returncode)
            for name in ("LAB_PASSWORD","LAB_SECRET","LAB_LOGIN"):
                assert os.environ[name].encode() not in checked.stdout+checked.stderr
            assert opts["REDIS_PASSWORD"].encode() not in checked.stdout+checked.stderr
        invalid={**opts,"REDIS_PASSWORD":"not-the-password"}
        probe(opts,0)
        probe(invalid,0,False)
        probe(invalid,1)
        for cfg in [{"RATELIMIT_STORE":"unsupported"},{"RATELIMIT_STORE":"redis"},{"SERVICE_IPEXTRACTIONMETHOD":"xff"},
                {"RATELIMIT_KIND":"cookie"},{"RATELIMIT_PERIOD":"0"},{"RATELIMIT_LIMIT":"0"}]:
            probe(cfg,1,False)
        print("PASS opt-in diagnostics, no online check for doctor, bad credentials and invalid configurations fail closed")
        settings={**PROXY,**DIRECT,**opts,"RATELIMIT_ENABLED":"true","RATELIMIT_LIMIT":"6"}
        other={**settings,"RATELIMIT_STORE":"redis","KEYVALUE_TYPE":"memory"}
        with candidate(db,folder,**settings) as first,candidate(db,folder,**other) as second:
            def concurrent(i):
                return request((first,second)[i%2],"/api/v2/info",None,ip=ADDR[2]).status_code
            with ThreadPoolExecutor(max_workers=12) as executor:
                statuses=list(executor.map(concurrent,range(40)))
            assert statuses.count(200)==6 and statuses.count(429)==34,sorted(statuses)
            assert redis("dbsize",db=0)=="0"
            token=login(first,ip=ADDR[0])
            login(second,ip=ADDR[0])
            login(first,429,ip=ADDR[0])
            assert redis("script","flush")=="OK"
            response=request(second,"/api/v2/user",token=token)
            assert response.headers["X-RateLimit-Remaining"]=="5"
            response=request(first,"/api/v2/user",token=token)
            assert response.headers["X-RateLimit-Remaining"]=="4"
            print("PASS two replicas, 40 concurrent requests, one shared allowance, isolated DB, script cache loss")
            avoid_boundary()
            # A syntactically valid start with no configured provider gets past
            # identity and the slot check but never sends audio or opens egress.
            for base in (first,second,first):
                with Peer(base+"/api/v2/ai/speech/live") as peer:
                    peer.send(action="start",token=token,connection_id="missing-fixture")
                    error=peer.receive()
                    assert error["type"]=="error" and error["code"] not in ("authentication","rate_limited")
            for base in (first,second):
                with Peer(base+"/api/v2/ai/speech/live") as peer:
                    peer.send(action="start",token="invalid")
                    assert peer.receive()["code"]=="authentication"
            request(first,"/api/v2/notes/live",429)
            keys=redis("keys","astering:limits:v1:*")
            assert ":pending:" in keys and ":speech:" in keys and token not in keys
            assert not any(addr in keys for addr in [*ADDR,"127.0.0.1"])
            pending=redis("keys","astering:limits:v1:pending:*")
            assert redis("hget",pending,"hits")=="2"
            print("PASS voice admission moves from IP to user, invalid first frames remain charged, keys omit PII")
            request(second,"/dav/",401,method="OPTIONS",basic=BAD,ip=ADDR[0])
            request(first,"/dav/",401,method="OPTIONS",basic=BAD,ip=ADDR[0])
            request(second,"/feeds/notifications.atom",429,basic=BAD,ip=ADDR[0])
            assert redis("client","kill","type","normal","skipme","yes").isdigit()
            result=request(first,"/api/v2/info",None,ip=ADDR[2])
            assert result.status_code in (429,503)
            time.sleep(.4)
            request(first,"/api/v2/info",429,ip=ADDR[2])
            print("PASS cross-replica Basic failures and connection loss never grant fresh in-memory allowances")
        assert db in created
        sql(db,(ROOT/"server/migrations/0004_realtime.up.sql").read_text())
        try:
            with candidate(db,folder,**DIRECT) as only:
                ordinary_sockets(only,only)
            settings={**DIRECT,**opts,"REDIS_DB":"3"}
            with candidate(db,folder,**settings) as first,candidate(db,folder,**settings) as second:
                ordinary_sockets(first,second,redis)
        finally:
            sql(db,(ROOT/"server/migrations/0004_realtime.down.sql").read_text())


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root=Path(work)
        path=root/"state.pgdump"
        restore(db,path,dump("reference",path))
        files=root/"files"
        files.mkdir()
        local(db,files)
        shared(db,files)
