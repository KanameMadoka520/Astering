"""Isolated .81 account lifecycle checks. Does not send email or wait for expiry."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import runpy
import secrets

src=Path(__file__).resolve().parents[3]/"app/src"
drive=runpy.run_path(str(src/"drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]
request="/user/deletion/request"
confirm="/user/deletion/confirm"
cancel="/user/deletion/cancel"


def checks(go,base,accounts):
    (uid,login,token,_),(_,_,other,_)=accounts
    old,user,second=client(go,token),client(base,token),client(base,other)
    proof={"password":login["password"]}
    for route in [confirm,request,cancel]:
        client(base,None)(route,body={},code=401)
    for service in [user,old]:
        for route in [request,cancel]:
            assert service(route,body={"password":"wrong"},code=403).json()["code"]==1011
        assert service(confirm,body={"token":secrets.token_urlsafe(34)},code=400).json()["code"]==1028

    def count():
        return sql(f"SELECT count(*) FROM user_tokens WHERE kind=3 AND user_id={uid}")

    def code(*,expired=False):
        # A synthetic confirmation from the test mailbox, unrelated to any
        # actual user, credential or SMTP delivery. Keep clear text in memory.
        value=secrets.token_hex(32)
        digest=sha256(value.encode()).hexdigest()
        offset="25 hours" if expired else "1 minute"
        sql(f"""INSERT INTO user_tokens(user_id,token,kind,created) VALUES(
            {uid},'{digest}',3,(clock_timestamp() AT TIME ZONE 'UTC')-interval '{offset}')""")
        return {"token":value}

    def state():
        return sql(f"""SELECT CASE WHEN deletion_scheduled_at IS NULL THEN 'safe'
            WHEN deletion_scheduled_at-(clock_timestamp() AT TIME ZONE 'UTC') BETWEEN interval '71 hours 59 minutes'
            AND interval '72 hours' THEN 'scheduled' ELSE 'unexpected' END FROM users WHERE id={uid}""")
    # Old .81 generates a token without a configured transport. The new
    # service must never report delivery or store an unusable token.
    user(request,body=proof,code=503)
    assert count()=="0"
    old(request,body=proof,code=204)
    assert count()=="1"
    user(cancel,body=proof,code=204)
    assert count()=="0" and state()=="safe"
    print("ok • active session, same .81 password check, no fake mail delivery, cancel clears outstanding proofs")
    expired=code(expired=True)
    user(confirm,body=expired,code=400)
    pending=code()
    assert second(confirm,body=pending,code=403).json()["code"]==1029
    assert count()=="2" and state()=="safe"
    old(confirm,body=pending,code=204)
    assert state()=="scheduled" and count()=="0"
    assert not user("/user").json()["deletion_scheduled_at"].startswith("0001-")
    user(cancel,body=proof,code=204)
    assert state()=="safe" and old("/user").json()["deletion_scheduled_at"].startswith("0001-")
    print("ok • .81 schedules, Rust cancels; expired and foreign proofs rejected")
    fresh=code()
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(lambda _:user(confirm,body=fresh,code=None),range(2)))
        assert sorted(r.status_code for r in results)==[204,400]
    assert count()=="0" and state()=="scheduled"
    assert not old("/user").json()["deletion_scheduled_at"].startswith("0001-")
    old(cancel,body=proof,code=204)
    assert state()=="safe" and user("/user").json()["deletion_scheduled_at"].startswith("0001-")
    print("ok • atomic confirmation across concurrent sessions, Rust schedules, .81 cancels")
    sql(f"UPDATE users SET issuer='external-synthetic' WHERE id={uid}")
    user(cancel,body={},code=204)
    user(request,body={},code=503)
    sql(f"UPDATE users SET issuer='local' WHERE id={uid}")
    user(cancel,body={},code=403)
    assert count()=="0" and state()=="safe"
    print("ok • external account confirmation compatible; issuer changes require renewed proof")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        accounts=[drive["acl"]["register"](base) for _ in range(2)]
        checks(go,base,accounts)
