"""Real TLS and signed synthetic OpenID tokens. No production key, service or address."""
import base64
import json
import os
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import time
from uuid import uuid4
import zlib

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import requests

from private_fixture import private_peer
from restore import database, dump, lab, restore, verify_lab
from traffic_http import candidate, previous, sql

DOMAIN="signin.example.invalid"
ISSUER=f"https://{DOMAIN}:8443/tenant"
ID="synthetic_directory"
CALLBACK="/api/v2/auth/openid/"+ID+"/callback"
REDIRECT=lab["ORIGIN"]+"/auth/openid/"+ID

MOCK = """\
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json, ssl, urllib.parse, time

fixture=json.loads(Path("settings").read_text())
identity=fixture["metadata"]
class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass
    def validate(self):
        return self.headers.get("Host")=="signin.example.invalid:8443" and self.connection.checked
    def send(self,data,raw=False):
        self.send_response(200)
        self.send_header("Content-Type","image/png" if raw else "application/json")
        payload=data if raw else json.dumps(data).encode()
        self.send_header("Content-Length",str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
    def do_GET(self):
        assert self.validate()
        if self.path=="/tenant/.well-known/openid-configuration":
            print("discover")
            if Path("mode").read_text()=="wrong_path":
                return self.send(dict(identity,token_endpoint=identity["issuer"]+"/unexpected"))
            return self.send(identity)
        if self.path=="/tenant/jwks":
            print("jwks")
            return self.send(fixture["public"])
        if self.path=="/tenant/userinfo":
            key=self.headers.get("Authorization","").removeprefix("Bearer ")
            print("userinfo")
            return self.send(json.loads(Path("settings").read_text())["userinfo"][key])
        if self.path=="/tenant/avatars/profile.png":
            assert self.headers.get("Authorization") is None
            print("portrait")
            for _ in range(250):
                if Path("mode").read_text()!="hold":
                    break
                time.sleep(.02)
            return self.send(Path("image").read_bytes(),True)
        print("unexpected")
        self.send_error(404)
    def do_POST(self):
        assert self.validate()
        if self.path!="/tenant/token":
            print("unexpected")
            self.send_error(404)
            return
        grants=json.loads(Path("settings").read_text())
        size=int(self.headers["Content-Length"])
        assert 0<size<2048
        data=urllib.parse.parse_qs(self.rfile.read(size).decode())
        assert data["client_id"]==["test-internal"]
        assert data["client_secret"]==[fixture["secret"]]
        assert data["redirect_uri"]==[grants["redirect"]]
        assert data["grant_type"]==["authorization_code"]
        print("exchange")
        self.send(grants["grants"][data["code"][0]])

tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("server.crt","server.key")
def sni(sock, name, ctx):
    sock.checked=(name=="signin.example.invalid")
tls.sni_callback=sni
http=HTTPServer(("0.0.0.0",8443),Peer)
http.socket=tls.wrap_socket(http.socket,server_side=True)
print("ready")
http.serve_forever()
"""


def image():
    def chunk(tag, data):
        block=tag+data
        return struct.pack(">I",len(data))+block+struct.pack(">I",zlib.crc32(block))
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR",struct.pack(">IIBBBBB",32,32,8,2,0,0,0))
            + chunk(b"IDAT",zlib.compress((b"\0"+b"\x13\x52\xaa"*32)*32))
            + chunk(b"IEND",b""))


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def fixture(signing_key=None, username=None):
    issuer=ISSUER
    secret=uuid4().hex
    signed=signing_key or Ed25519PrivateKey.generate()
    public=signed.public_key().public_bytes(serialization.Encoding.Raw,serialization.PublicFormat.Raw)
    metadata=dict(issuer=issuer, authorization_endpoint=issuer+"/authorize",token_endpoint=issuer+"/token",
                  jwks_uri=issuer+"/jwks",userinfo_endpoint=issuer+"/userinfo",end_session_endpoint=issuer+"/end",
                  id_token_signing_alg_values_supported=["EdDSA"],
                  token_endpoint_auth_methods_supported=["client_secret_post"])
    jwks=dict(keys=[dict(kty="OKP",crv="Ed25519",use="sig",kid="lab-signin",alg="EdDSA",x=b64(public))])
    common=dict(iss=issuer,aud="test-internal",sub="fixture-person",name="Entry",
                email="identity@example.invalid",email_verified=True,
                preferred_username="fixture-agent",iat=int(time.time()),exp=int(time.time())+600)
    if username:
        common.update(sub=username,preferred_username=username,email=username+"@example.invalid")
    person=dict(sub=common["sub"],email="trap@example.invalid",name="Changed",email_verified=True,
                vikunja_groups=[dict(oidcID="one",name="Designers")],
                picture=issuer+"/avatars/profile.png")
    other=dict(sub="different",preferred_username="second-client",email="second@example.invalid")
    grants,info={},{}
    for code,claims,extra in [
        ("start",{},{}),
        ("legacy",{},dict(picture="")),
        ("parallel",other,dict(sub=other["sub"],vikunja_groups=[])),
        ("parallel_missing",other,dict(sub=other["sub"],vikunja_groups=[],picture="")),
        ("conflict",{},dict(sub="somebody-else")),
        ("subject",dict(nonce="nonce-42"),{}),
        ("missing",{},dict(vikunja_groups=[],picture="")),
        ("other_path",{},dict(picture=issuer+"/unexpected")),
    ]:
        first=b64(b'{"alg":"EdDSA","kid":"lab-signin"}')
        text=first+"."+b64(json.dumps(common|claims).encode())
        token=text+"."+b64(signed.sign(text.encode()))
        access=uuid4().hex
        grants[code]=dict(id_token=token,access_token=access,token_type="Bearer")
        info[access]=person|extra
    return dict(secret=secret,metadata=metadata,redirect=REDIRECT,public=jwks,grants=grants,userinfo=info)



def settings(fix, work, address):
    pin = dict(provider=ID,issuer=ISSUER,address=address,
               ca_pem=(work/"ca.crt").read_text(),
               token_path="/tenant/token",jwks_path="/tenant/jwks",
               userinfo_path="/tenant/userinfo", avatar_prefix="/tenant/avatars/")
    provider = dict(authurl=ISSUER,name=fix.get("provider_name","Synthetic provider"),
                    clientid="test-internal",clientsecret=fix["secret"],
                    requireavailability=True)
    return dict(AUTH_OPENID_ENABLED="true", AUTH_OPENID_PROVIDERS=json.dumps({ID:provider}),
                AUTH_OPENID_PRIVATE_UPSTREAM=json.dumps(pin),AUTH_OPENID_SYNC_AVATAR="true")


def verify(db, work, fix, host, events, mode):
    files=work/"files"
    files.mkdir()
    flags=settings(fix,work,host)|dict(RATELIMIT_NOAUTHLIMIT="60")
    def denied(override):
        with_flags=flags|override
        try:
            with candidate(db,files,**with_flags):
                raise AssertionError("Invalid private issuer was accepted")
        except RuntimeError as err:
            assert str(err)=="Rust refused traffic configuration"
    def pin(**fields):
        policy=json.loads(flags["AUTH_OPENID_PRIVATE_UPSTREAM"])
        return dict(AUTH_OPENID_PRIVATE_UPSTREAM=json.dumps(policy|fields))
    for variant in [pin(jwks_path="/tenant/token"),pin(address="127.0.0.1"),pin(provider="not-linked"),
                    pin(avatar_prefix="/tenant/"),pin(ca_pem=(work/"untrusted.crt").read_text())]:
        denied(variant)
        assert events()==["ready"]
    mode.write_text("wrong_path")
    denied({})
    assert events()==["ready","discover"]
    mode.write_text("normal")
    print("PASS wrong private grant, trust anchor and substituted OAuth endpoint declined")
    with requests.Session() as session:
        session.trust_env=False
        with candidate(db,files,**flags) as base:
            def login(code, status=200, **details):
                req=dict(code=code,redirect_url=REDIRECT)|details
                r=session.post(base+CALLBACK,json=req,timeout=10)
                assert r.status_code==status,(r.status_code,status)
                assert fix["secret"] not in r.text and host not in r.text
                return r.json()

            assert events()==["ready","discover","discover","jwks"]
            info=session.get(base+"/api/v2/info",timeout=8)
            assert info.status_code==200 and fix["secret"] not in info.text and "CERTIFICATE" not in info.text
            assert host not in info.text
            providers=info.json()["auth"]["openid_connect"]["providers"]
            assert providers[0]["key"]==ID
            print("PASS private issuer discovery and signing key, provider details contain no deployment secrets")
            login("conflict",400)
            login("subject",400,nonce="wrong")
            assert sql(db,"SELECT count(*) FROM users WHERE username='fixture-agent'")=="0"
            print("PASS wrong UserInfo subject and wrong nonce rejected before account creation")
            token=login("subject",nonce="nonce-42")["token"]
            auth={"Authorization":"Bearer "+token}
            user=session.get(base+"/api/v2/user",headers=auth,timeout=10).json()
            assert user["username"]=="fixture-agent" and user["name"]=="Entry"
            assert user["email"]=="identity@example.invalid"
            assert not user["is_admin"] and not user["is_local_user"]
            assert user["auth_provider"]=="Synthetic provider"
            uid=user["id"]
            group=f"SELECT count(*) FROM team_members m JOIN teams t ON m.team_id=t.id WHERE m.user_id={uid} AND t.issuer='{ISSUER}'"
            assert sql(db,group)=="1"
            print("PASS missing picture triggers secondary lookup and team sync, ID token remains authoritative")
            def avatar(source,account=uid):
                for _ in range(60):
                    out=sql(db,f"SELECT avatar_provider,avatar_file_id FROM users WHERE id={account}")
                    if out.startswith(source+"|"):
                        return int(out.split("|")[-1])
                    time.sleep(.1)
                raise AssertionError("Avatar profile did not reach expected state")

            portrait=avatar("openid")
            assert portrait>0 and events().count("portrait")==1
            q=f"SELECT count(*) FROM files WHERE id={portrait} AND created_by_id={uid} AND mime='image/png'"
            assert sql(db,q)=="1"
            print("PASS one authorized profile image, signed-in owner only, no bearer header")
            assert session.get(base+"/api/v2/admin/users",headers=auth,timeout=8).status_code==404
            # The group also owns a real ACL. Removing it must protect the resource
            # even on a previously issued token. The background download must not
            # reuse the grant to fetch an arbitrary IdP service endpoint.
            group_id=int(sql(db,f"SELECT team_id FROM team_members WHERE user_id={uid}"))
            unrelated=int(sql(db,f"""INSERT INTO teams(name,description,external_id,issuer,is_public,
                 created_by_id,created,updated) VALUES('Separate','','one','https://other.invalid/',false,
                 {uid},now(),now()) RETURNING id"""))
            sql(db,f"INSERT INTO team_members(team_id,user_id,admin,created) VALUES({unrelated},{uid},false,now())")
            isolated=f"SELECT count(*) FROM team_members WHERE team_id={unrelated} AND user_id={uid}"
            project=int(sql(db,"SELECT id FROM projects WHERE owner_id<>"+str(uid)+" ORDER BY id LIMIT 1"))
            sql(db,f"INSERT INTO team_projects(team_id,project_id,permission,created,updated) VALUES({group_id},{project},1,now(),now())")
            def resource():
                return session.get(base+f"/api/v2/projects/{project}",headers=auth,timeout=8).status_code

            assert resource()==200
            login("other_path")
            login("missing")
            assert sql(db,group)=="0" and resource() in (403,404)
            assert sql(db,isolated)=="1"
            assert avatar("default")==portrait and sql(db,q)=="1"
            assert "unexpected" not in events()
            print("PASS group revocation limited to one issuer, avatar reset retains file, other path never requested")
            def suspend_until(action):
                mode.write_text("hold")
                attempts=events().count("portrait")
                try:
                    login("start")
                    for _ in range(40):
                        if events().count("portrait")==attempts+1:
                            break
                        time.sleep(.05)
                    else:
                        raise AssertionError("Profile fetch did not start")
                    action()
                finally:
                    mode.write_text("normal")

            login("start")
            count=f"SELECT count(*) FROM files WHERE created_by_id={uid}"
            assert avatar("openid")==portrait and sql(db,count)=="1"
            print("PASS restored profile image reused the same active personal file")
            login("missing")
            assert avatar("default")==portrait
            # A different account on the same bounded queue serves as a
            # completion barrier. No sleeps are used to infer asynchronous success.
            def move(action,revision):
                changed=session.patch(base+f"/api/v2/drive/files/{portrait}",headers=auth,
                    json=dict(revision=revision,action=action,confirm=True),timeout=4)
                assert changed.status_code==200 and changed.json()["revision"]==revision+1
            def initials():
                changed=session.put(base+"/api/v2/user/settings/avatar/provider",headers=auth,
                                    json=dict(avatar_provider="initials"),timeout=4)
                assert changed.status_code==200

            suspend_until(lambda: move("trash",1))
            login("parallel")
            parallel=int(sql(db,"SELECT id FROM users WHERE username='second-client'"))
            second=avatar("openid",parallel)
            assert second!=portrait
            assert avatar("default")==portrait and sql(db,count)=="1"
            login("start")
            login("parallel_missing")
            assert avatar("default",parallel)==second
            assert avatar("default")==portrait and sql(db,count)=="1"
            print("PASS in-flight or later sign-in cannot reattach or duplicate a trashed original")
            move("restore",2)
            suspend_until(initials)
            login("parallel")
            assert avatar("openid",parallel)==second
            assert avatar("initials")==portrait and sql(db,count)=="1"
            before=events().count("portrait")
            login("start")
            assert sql(db,group)=="1" and resource()==200
            assert avatar("initials")==portrait and events().count("portrait")==before
            print("PASS original subject matched, no duplicate person, manual avatar retained")
            logout=session.post(base+"/api/v2/logout",headers=auth,timeout=8)
            assert logout.status_code==200 and logout.json()["oidc_logout_url"].startswith(ISSUER+"/end?")
            last=login("start")["token"]
            assert events().count("portrait")==before and "unexpected" not in events()
            print("PASS end-session and reauthentication")
        with previous(db, files) as legacy:
            old=session.get(legacy+"/api/v2/user",headers={"Authorization":"Bearer "+last},timeout=9)
            assert old.status_code==200 and old.json()["id"]==uid
            print("PASS .81 can resume an OpenID session created by new service")
        with candidate(db,files,**flags) as base:
            active={"Authorization":"Bearer "+last}
            profile=session.get(base+"/api/v2/user",headers=active,timeout=9)
            assert profile.status_code==200 and profile.json()["id"]==uid
            sql(db,f"UPDATE users SET status=2 WHERE id={uid}")
            assert session.get(base+"/api/v2/user",headers=active,timeout=9).status_code!=200
            login("missing",412)
            assert sql(db,group)=="1"
            print("PASS restart identity continuity, blocked session and no team edits after suspension")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        fix=fixture()
        documents=dict(image=image(),settings=json.dumps(fix).encode())
        with private_peer(root,DOMAIN,MOCK,documents) as (host,events,mode):
            verify(db,root,fix,host,events,mode)
