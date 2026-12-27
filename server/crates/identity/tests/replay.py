"""TOTP multi-process integration test. Isolated PostgreSQL schema, no mail.
Requires an independent OTP library (pyotp), not access to any real user.
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import runpy
import subprocess
import tempfile
import time

import pyotp

src = Path(__file__).resolve().parents[2] / "app" / "src"
test = runpy.run_path(str(src/"retirement/interop.py"))
identity, drive, sql, schema = [test[k] for k in ("identity","drive","sql","schema")]
call, pair = identity["call"], identity["pair"]
ROOT = "/v2/user/settings/totp"


def deployment(files, *, fail=False, required=True):
    url = f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity?options=-csearch_path%3D{schema}"
    return test["local"](files, fail=fail, DATABASE_URL=url, ASTERING_SERVICE_BCRYPTROUNDS="4",
                         ASTERING_AUTH_TOTP_REQUIRE_SHARED=str(required).lower())


def migrate(direction, *, forbidden=False):
    body = (test["migrations"]/f"0007_totp_replay.{direction}.sql").read_text()
    statement = f"BEGIN; SET LOCAL search_path TO {schema}; {body} COMMIT;"
    cmd = [*identity["COMPOSE"], "exec", "-T", "db", "psql", "-X", "-v", "ON_ERROR_STOP=1",
           "-U", "lab", "-d", "identity", "-qAt"]
    result = subprocess.run(cmd, input=statement, text=True, capture_output=True, timeout=15)
    if forbidden:
        assert result.returncode and "wait for all TOTP steps" in result.stderr
    else:
        assert not result.returncode, result.stderr[:100]


def enroll(base):
    uid, login, token, _ = drive["acl"]["register"](base)
    proof = {"password":login["password"]}
    draft = call(base, ROOT + "/enroll", token=token, data=proof).json()
    verifier = pyotp.parse_uri(draft["url"])
    code = verifier.now()
    call(base, ROOT + "/enable", token=token, data={**proof, "passcode":code})
    return uid, login, verifier, code


def next_step(accounts):
    deadline=time.monotonic()+70
    while any(verifier.now()==prev for _,_,_,verifier,prev in accounts):
        if time.monotonic()>deadline:
            raise TimeoutError("no new authenticator passcode")
        time.sleep(.2)


def compatibility(files):
    # Independent users in the .81 lab and 0007 schema. No stored secrets or
    # alternate clock inputs. The app must accept the same SID after disable.
    with identity["servers"]() as (go,_), deployment(files) as rust:
        targets=[(go,drive["sql"]), (rust,sql)]
        accounts=[(host,*enroll(host)) for host,_ in targets]
        for (_,query),(_,uid,_,_,_) in zip(targets,accounts,strict=True):
            assert query(f"SELECT count(*) FROM sessions WHERE user_id={uid}")=="0"
        print("PASS .81 and Rust revoke existing sessions on enable")
        next_step(accounts)
        sessions=[]
        for i,(host,uid,login,verifier,_) in enumerate(accounts):
            code=verifier.now()
            sid,cookie=pair(call(host,"/v2/login",data={**login,"totp_passcode":code}))
            sessions.append((sid,cookie))
            accounts[i]=(host,uid,login,verifier,code)
        next_step(accounts)
        for (_,query),(host,uid,login,verifier,_),(sid,cookie) in zip(targets,accounts,sessions,strict=True):
            response=call(host,ROOT+"/disable",token=sid,
                          data={"password":login["password"],"totp_passcode":verifier.now()})
            assert response.json()["message"]=="TOTP was disabled successfully."
            assert query(f"SELECT count(*) FROM totp WHERE user_id={uid}")=="0"
            assert query(f"SELECT count(*) FROM sessions WHERE user_id={uid}")=="1"
            assert call(host,"/v2/user",token=sid).json()["id"]==uid
            assert call(host,ROOT,token=sid,code=412).json()["code"]==1016
            assert pair(call(host,"/v2/user/token/refresh",cookie=cookie,method="POST"))[0]
            assert pair(call(host,"/v2/login",data=login))[0]
        print("PASS .81 and Rust disable with fresh account proof, retain SID and refresh, permit password login")


def check(files):
    with deployment(files,fail=True):
        pass
    with deployment(files,required=False) as base:
        prior_id, prior, verifier, _ = enroll(base)
    print("PASS before 0007 explicit shared gate refuses startup, optional .81 schema accepted")
    migrate("up")
    with deployment(files) as base:
        rejected = call(base,"/v2/login",data={**prior,"totp_passcode":verifier.now()},code=412)
        assert rejected.json()["code"]==1039
        assert sql(f"SELECT cardinality(used_steps) FROM aster_totp_replay WHERE user_id={prior_id}")=="3"
        uid, login, verifier, first = enroll(base)
    print("PASS migration quarantines preexisting factors, post-migration enrolment succeeds")
    with deployment(files) as left, deployment(files,required=False) as right:
        for host in [left,right]:
            r = call(host,"/v2/login",data={**login,"totp_passcode":first},code=412)
            assert r.json()["code"]==1039
        print("PASS replays rejected across fresh processes, automatic and required shared guard")
        # Use the next legitimate time slot. Never alter service clocks.
        deadline=time.monotonic()+40
        while verifier.now()==first and time.monotonic()<deadline:
            time.sleep(.25)
        current=verifier.now()
        assert current!=first
        def use(host):
            return drive["client"](host,None)("/login",body={**login,"totp_passcode":current},code=None)
        # A failed session write must roll back factor consumption. A check
        # on this synthetic user's test table reproduces a storage failure.
        sql(f"ALTER TABLE sessions ADD CONSTRAINT replay_fault CHECK(user_id <> {uid})")
        try:
            assert use(left).status_code==500
            assert sql(f"SELECT count(*) FROM sessions WHERE user_id={uid}")=="0"
            assert sql(f"SELECT cardinality(used_steps) FROM aster_totp_replay WHERE user_id={uid}")=="1"
        finally:
            sql("ALTER TABLE sessions DROP CONSTRAINT replay_fault")
        print("PASS failed session insert rolls back consumption atomically")
        with ThreadPoolExecutor(max_workers=2) as pool:
            result = sorted(pool.map(use,[left,right]),key=lambda r:r.status_code)
        assert [r.status_code for r in result]==[200,412]
        bearer,_=pair(result[0])
        assert result[1].json()["code"]==1039
        assert sql(f"SELECT count(*) FROM sessions WHERE user_id={uid}")=="1"
        print("PASS simultaneous HTTP logins issue exactly one session")
        status = call(left,ROOT,token=bearer).json()
        assert status["enabled"] and not status.get("url") and not status.get("secret")
        attempt = call(right,ROOT + "/disable", token=bearer,
                       data={"password":login["password"], "totp_passcode":current}, code=412)
        assert attempt.json()["code"]==1039
        assert call(left,ROOT,token=bearer).json()["enabled"]
        print("PASS cross-route replay cannot disable the active second factor")
    with deployment(files) as left, deployment(files) as right:
        assert use(left).json()["code"]==1039
        for i in range(10):
            # Invalid syntax exercises the failure budget without generating guesses.
            r = call([left,right][i%2],"/v2/login",data={**login,"totp_passcode":"invalid"},code=412)
            assert r.json()["code"]==1017
        assert sql(f"SELECT failures FROM aster_totp_replay WHERE user_id={uid}")=="10"
        assert sql(f"SELECT status FROM users WHERE id={uid}")=="3"
        call(left,"/v2/user",token=bearer,code=401)
        print("PASS process restart preserves receipt, invalid-attempt budget and session lockout shared")
    migrate("down",forbidden=True)
    print("PASS downgrade refused during replay window")
    compatibility(files)
    deadline=time.monotonic()+110
    while sql("""SELECT EXISTS (SELECT FROM aster_totp_replay
        WHERE floor(extract(epoch FROM clock_timestamp())/30)::bigint-1<=ANY(used_steps))""")=="t":
        if time.monotonic()>=deadline:
            raise TimeoutError("test database clock did not advance")
        time.sleep(2)
    migrate("down")
    with deployment(files,fail=True):
        pass
    with deployment(files,required=False) as legacy:
        call(legacy,"/v2/login",data=prior,code=412)
        assert sql(f"SELECT status FROM users WHERE id={uid}")=="3"
    print("PASS natural expiration permits downgrade, locked state and TOTP preserved")
    sql("CREATE TABLE aster_totp_replay(user_id bigint PRIMARY KEY)")
    with deployment(files,fail=True,required=False):
        pass
    print("PASS incomplete migration cannot silently enable in-process fallback")


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as work, test["isolated"](Path(work)):
        assert sql("SELECT current_schema()")==schema
        check(Path(work))
