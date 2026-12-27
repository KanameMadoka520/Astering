"""One real authorization restart and TOTP challenge using generated credentials only."""
import base64
import json
import os
from pathlib import Path
import re
import select
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import pyotp
import requests

from oidc_tls import CALLBACK, ID, MOCK, DOMAIN, b64, fixture, image, settings
from private_fixture import private_peer
from preview import preview_root
from restore import created, database, dump, lab, psql, restore, verify_lab, ROOT
from traffic_http import BIN, config, sql


def challenge(fix,key,path,nonce):
    assert re.fullmatch(r"[a-f0-9]{64}",nonce)
    grant=fix["grants"]["legacy"]
    head,payload,_=grant["id_token"].split(".")
    claims=json.loads(base64.urlsafe_b64decode(payload+"="*(-len(payload)%4)))
    claims.update(nonce=nonce,iat=int(time.time()),exp=int(time.time())+120)
    body=head+"."+b64(json.dumps(claims).encode())
    token=body+"."+b64(key.sign(body.encode()))
    code=uuid4().hex
    # Invalidate the previous code when the browser obtains another one.
    snapshot={**fix,"grants":{code:dict(grant,id_token=token)}}
    path.with_suffix(".tmp").write_text(json.dumps(snapshot))
    path.with_suffix(".tmp").replace(path)
    return code


def browser(origin,fix,key,path,factor,engine):
    allowed=("PATH","HOME","TMPDIR","PLAYWRIGHT_BROWSERS_PATH","LD_LIBRARY_PATH","XDG_RUNTIME_DIR")
    env={k:os.environ[k] for k in allowed if k in os.environ}
    if engine=="webkit":
        for option in ("XDG_DATA_DIRS","GIO_EXTRA_MODULES","GST_PLUGIN_PATH_1_0","__EGL_VENDOR_LIBRARY_DIRS",
                       "LIBGL_DRIVERS_PATH","LIBGL_ALWAYS_SOFTWARE","EGL_PLATFORM"):
            if option in os.environ:
                env[option]=os.environ[option]
        launcher=Path(os.environ["ASTERING_LAB_DIR"])/"wk-browser"
        if launcher.is_file():
            env["BROWSER_PATH"]=str(launcher)
    env.update(LAB_ORIGIN=origin,ENGINE=engine)
    node=sp.Popen(["node","tests/oidc.mjs"],cwd=ROOT/"web",env=env,stdin=sp.PIPE,
                  stdout=sp.PIPE,stderr=sp.DEVNULL,text=True)
    try:
        # Never echo URLs, authorization codes, assertions or OTPs.
        for stage in ("start","retry","verify","ready"):
            if not select.select([node.stdout],[],[],40)[0]:
                raise TimeoutError(f"{engine} waiting for {stage}")
            step,_,data=node.stdout.readline().strip().partition(" ")
            if not step or step=="failed":
                raise RuntimeError(f"{engine} did not complete {stage} ({data[:32] if re.fullmatch('[a-z0-9-]*',data) else 'none'})")
            assert step==stage,stage
            if stage=="ready":
                break
            response=factor.now() if stage=="verify" else challenge(fix,key,path,data)
            node.stdin.write(response+"\n")
            node.stdin.flush()
        assert node.wait(timeout=12)==0
    finally:
        if node.poll() is None:
            node.terminate()
            node.wait(timeout=12)


def check(db,work,fix,key,host,events,variant):
    files=work/"files"
    files.mkdir()
    flags=settings(fix,work,host)
    env=config(db,files,**flags,WEB_ROOT=str(preview_root(variant)))
    origin="http://"+env["ASTERING_SERVICE_INTERFACE"]
    env["ASTERING_SERVICE_PUBLICURL"]=origin+"/"
    fix["redirect"]=origin+"/auth/openid/"+ID
    path=work/"peer"/"settings"
    path.write_text(json.dumps(fix))
    backend=sp.Popen([BIN],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    try:
        lab["wait_for_service"](origin+"/api")
        assert backend.poll() is None
        for engine in ("chromium","firefox","webkit"):
            # Distinct subjects prevent a successful time step in one browser
            # from legitimately blocking the same step in another.
            username="fixture-"+engine
            new=fixture(key,username)
            fix.update(grants=new["grants"],userinfo=new["userinfo"])
            path.write_text(json.dumps(fix))
            with requests.Session() as session:
                session.trust_env=False
                response=session.post(origin+CALLBACK,json=dict(code="legacy",redirect_url=fix["redirect"]),timeout=9)
                assert response.status_code==200
            uid=int(sql(db,f"SELECT id FROM users WHERE username='{username}'"))
            initial=f"SELECT count(*) FROM sessions WHERE user_id={uid}"
            assert sql(db,initial)=="1"
            secret=pyotp.random_base32()
            assert db in created
            statement=f"DELETE FROM totp WHERE user_id={uid};INSERT INTO totp(user_id,secret,enabled) VALUES({uid},'{secret}',true)"
            sp.run([*psql,db],text=True,input=statement,capture_output=True,check=True,timeout=10)
            before=events().count("exchange")
            browser(origin,fix,key,path,pyotp.TOTP(secret),engine)
            assert events().count("exchange")==before+2 and "unexpected" not in events()
            assert sql(db,initial)=='2'
            print(f"PASS {engine} state and nonce, fresh authorization after TOTP challenge, same account")
    finally:
        backend.terminate()
        backend.wait(timeout=12)


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    variant=sys.argv[1] if len(sys.argv)>1 else None
    with database("c") as db, TemporaryDirectory() as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        key=Ed25519PrivateKey.generate()
        fix=fixture(key)
        documents=dict(image=image(),settings=json.dumps(fix).encode())
        with private_peer(root,DOMAIN,MOCK,documents) as (host,events,mode):
            check(db,root,fix,key,host,events,variant)
