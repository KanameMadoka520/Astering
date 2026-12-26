"""Dual process PKCE, refresh and CalDAV. Synthetic identity lab only."""
from base64 import urlsafe_b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import runpy
import secrets
import requests

src=Path(__file__).resolve().parents[3]/"app/src"
drive=runpy.run_path(str(src/"drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]
issue=runpy.run_path(str(src/"tokens/interop.py"))["issue"]
auth="/oauth/authorize"
exchange="/oauth/token"
dav="/user/settings/token/caldav"


def challenge(verifier):
    return urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().strip("=")


def form(base,data,code=200):
    with requests.Session() as session:
        session.trust_env=False
        result=session.post(base+"/v2"+exchange,data=data,allow_redirects=False,timeout=10,
            headers={"Content-Type":"application/x-www-form-urlencoded; charset=utf-8"})
        assert result.status_code==code,result.status_code
        return result


def checks(go,base,records):
    (uid,login,token,_),(tid,_,other,_)=records
    owner,old,second=client(base,token),client(go,token),client(base,other)
    anon=client(base,None)
    verifier=secrets.token_urlsafe(34)
    args=dict(response_type="code",client_id="astering",redirect_uri="astering-desktop://callback",state="test",
        code_challenge=challenge(verifier),code_challenge_method="S256")
    def grant(api,redirect=None):
        data={**args,"redirect_uri":redirect or args["redirect_uri"]}
        r=api(auth,body=data)
        code=r.json()
        assert code["$schema"].endswith("/AuthorizeResponse.json") and len(code["code"])==64
        assert code["redirect_uri"]==data["redirect_uri"] and code["state"]=="test"
        assert not r.cookies
        digest=sha256(code["code"].encode()).hexdigest()
        assert sql(f"SELECT count(*) FROM oauth_codes WHERE user_id={uid} AND code='{digest}' AND expires_at>now()")=="1"
        return dict(code=code["code"],grant_type="authorization_code",code_verifier=verifier,client_id=args["client_id"],
            redirect_uri=data["redirect_uri"])

    def valid(r,base):
        data=r.json()
        assert not r.cookies and "no-store" in r.headers.get("Cache-Control","")
        assert data["$schema"].endswith("/TokenResponse.json") and data["token_type"]=="bearer"
        assert int(data["expires_in"])>0 and data["access_token"]!=data["refresh_token"]
        assert client(base,data["access_token"])("/user").json()["id"]==uid
        return dict(grant_type="refresh_token",refresh_token=data["refresh_token"])

    anon(auth,body=args,code=401)
    for service in [old,owner]:
        for key,value,code in [("redirect_uri","https://example.test/invalid",17002),("code_challenge_method","plain",17003)]:
            assert service(auth,body={**args,key:value},code=400).json()["code"]==code
    key=issue(owner,{"projects":["read_all"]})
    client(base,key["token"])(auth,body=args,code=403)
    assert anon(exchange,body={"grant_type":"unknown"},code=400).json()["code"]==17007
    print("ok • issuer requires a human SID, rejects foreign callback URLs, missing S256 and API tokens")

    request=grant(old,"vikunja-flutter://callback")
    refresh=valid(form(base,request),go)
    on_go=valid(client(go,None)(exchange,body=refresh),base)
    anon(exchange,body=refresh,code=401)
    valid(form(base,on_go),go)
    issued=grant(owner,"http://127.0.0.1:19871/cb")
    again=valid(client(go,None)(exchange,body=issued),base)
    valid(anon(exchange,body=again),go)
    print("ok • .81 issues and Rust redeems, then reverse; body-only native refresh rotates across both")

    for field,bad,reason in [("client_id","different",17001),("redirect_uri","http://localhost:9000/cb",17002),
                              ("code_verifier",secrets.token_urlsafe(34),17006)]:
        fields=grant(owner)
        assert anon(exchange,body={**fields,field:bad},code=400).json()["code"]==reason
        assert anon(exchange,body=fields,code=400).json()["code"]==17004
    expired=grant(owner)
    sql(f"UPDATE oauth_codes SET expires_at=now()-INTERVAL '1 hour' WHERE user_id={uid}")
    assert anon(exchange,body=expired,code=400).json()["code"]==17005
    assert anon(exchange,body=expired,code=400).json()["code"]==17004
    form(base,b"code=bad%2",400)
    form(base,b"code=x&code=y",400)
    form(base,b"code="+b"x"*65536,413)
    print("ok • failure consumes the one-time grant, including expiry; duplicate, malformed and oversized forms rejected")

    data=grant(owner)
    with ThreadPoolExecutor(4) as worker:
        statuses=list(worker.map(lambda _:anon(exchange,body=data,code=None).status_code,range(4)))
    assert sorted(statuses)==[200,400,400,400]
    native=identity["call"](base,"/v1"+auth,token=token,data=args).json()
    response=identity["call"](base,"/v1"+exchange,data={**data,"code":native["code"]})
    assert not response.cookies and "$schema" not in response.json()
    assert client(go,response.json()["access_token"])("/user").json()["id"]==uid
    print("ok • one redemption wins among four contenders and v1 app issuance remains usable by .81")

    anon(dav,code=401)
    client(base,key["token"])(dav,code=401)
    a=owner(dav,method="POST",code=201).json()
    b=old(dav,method="POST",code=201).json()
    for r in [a,b]:
        assert len(r["token"])==64 and r["$schema"].endswith("/Token.json")
        assert sql(f"SELECT count(*) FROM user_tokens WHERE kind=4 AND user_id={uid} AND id={int(r['id'])} AND token LIKE '$2%'")=="1"
        second(dav+"/"+str(r["id"]),method="DELETE",code=204)
        assert r["token"] not in owner(dav).text
    for page in [1,2,3]:
        path=f"{dav}?page={page}&per_page=1"
        listed=identity["normalized"](owner(path))
        assert listed==identity["normalized"](old(path)) and listed["total"]==2
        assert all(not x["token"] for x in listed["items"])
    def old_basic(value,expected):
        with requests.Session() as session:
            session.trust_env=False
            response=session.request("OPTIONS",go.removesuffix("/api")+"/dav/",auth=(login["username"],value),
                timeout=12,allow_redirects=False)
            assert response.status_code==expected,response.status_code
    old_basic(a["token"],200)
    old(dav+"/"+str(a["id"]),method="DELETE",code=204)
    old_basic(a["token"],401)
    owner(dav+"/"+str(b["id"]),method="DELETE",code=204)
    assert not old(dav).json()["items"]
    print("ok • bcrypt DAV tokens, pagination and one-time disclosure, cross-owner no-op and .81 Basic revocation")

    made=identity["call"](base,"/v1"+dav,method="PUT",token=token,code=201).json()
    assert identity["call"](base,"/v1"+dav,token=token).json()[0]["id"]==made["id"]
    identity["call"](base,"/v1"+dav+"/"+str(made["id"]),token=token,method="DELETE")
    assert old(dav).json()["total"]==0 and second(dav).json()["total"]==0
    print("ok • legacy PUT, raw array and DELETE message; no other account's token affected")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        checks(go,base,[drive["acl"]["register"](base) for _ in range(2)])
