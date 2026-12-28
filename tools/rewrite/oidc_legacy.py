"""Log in with the .81 callback, stop it and exercise both SID and subject on Rust."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
import requests

from config_http import IMAGE
from oidc_tls import CALLBACK, DOMAIN, ID, ISSUER, MOCK, REDIRECT, fixture, image, settings
from private_fixture import private_peer
from restore import created, database, dump, lab, restore, verify_lab
from traffic_http import candidate, sql


@contextmanager
def legacy(db,work,files,fix,host,*,public_url=None):
    assert db in created
    # Test-only root in the .81 process, no modification of host trust stores,
    # open proxies or outbound traffic. Only the test peer IP is registered.
    verify_lab()
    stage=work/"legacy"
    stage.mkdir(exist_ok=True)
    (stage/"ca.crt").write_bytes((work/"ca.crt").read_bytes())
    provider=json.loads(settings(fix,work,host)["AUTH_OPENID_PROVIDERS"])
    config=dict(service=dict(rootpath="/fixture",publicurl=public_url or lab["ORIGIN"]+"/",
                              secret=os.environ["LAB_SECRET"],enableregistration=False,interface=":3456"),
                auth=dict(openid=dict(enabled=True,providers=provider)),
                database=dict(type="postgres",host="db",user="lab",password=os.environ["LAB_PASSWORD"],
                              database=db,sslmode="disable"),
                files=dict(type="local",basepath="/uploads"),mailer=dict(enabled=False))
    (stage/"site.yml").write_text(json.dumps(config))
    for path in (stage,files,*stage.iterdir()):
        os.chown(path,1000,1000)
    container=sp.check_output(["docker","run","--pull","never","-d","--network",lab["NETWORK"],
                  "--mount",f"type=bind,src={stage},dst=/fixture,readonly",
                  "--mount",f"type=bind,src={files},dst=/uploads",
                  "--add-host",f"{DOMAIN}:{host}","-e","SSL_CERT_FILE=/fixture/ca.crt",
                  "-e","VIKUNJA_SERVICE_ROOTPATH","-e","VIKUNJA_DATABASE_PATH",
                  IMAGE,"--config","/fixture/site.yml","web"],text=True,env={"PATH":os.environ["PATH"]}).strip()
    try:
        base=f'http://{lab["address"](container)}:3456'
        lab["wait_for_service"](base+"/api")
        yield base
    finally:
        sp.run(["docker","rm","-fv",container],check=True,stdout=sp.DEVNULL)


def verify(db,work,fix,host,events):
    files=work/"uploads"
    files.mkdir()
    flags=settings(fix,work,host)
    with requests.Session() as session:
        session.trust_env=False
        def login(code):
            response=session.post(base+CALLBACK,json=dict(code=code,redirect_url=REDIRECT),timeout=15)
            assert response.status_code==200,(response.status_code,events())
            return {"Authorization":"Bearer "+response.json()["token"]}
        def profile(auth):
            response=session.get(base+"/api/v2/user",headers=auth,timeout=10)
            assert response.status_code==200
            return response.json()
        with legacy(db,work,files,fix,host) as base:
            providers=session.get(base+"/api/v2/info",timeout=10).json()["auth"]["openid_connect"]["providers"]
            assert providers[0]["key"]==ID
            origin=login("legacy")
            user=profile(origin)
            assert user["username"]=="fixture-agent"
            uid=user["id"]
            group=f"SELECT team_id FROM team_members WHERE user_id={uid}"
            team=int(sql(db,group))
            inbox=int(sql(db,f"SELECT default_project_id FROM users WHERE id={uid}"))
            assert int(sql(db,f"SELECT count(*) FROM users WHERE issuer='{ISSUER}'"))==1
            assert team>0 and inbox>0
            print("PASS .81 signs in with an isolated TLS issuer, creating user, inbox and team")
        with candidate(db,files,**flags) as base:
            assert profile(origin)["id"]==uid
            newer=login("legacy")
            assert profile(newer)["id"]==uid
            assert int(sql(db,group))==team
            assert int(sql(db,f"SELECT default_project_id FROM users WHERE id={uid}"))==inbox
            assert int(sql(db,f"SELECT count(*) FROM users WHERE issuer='{ISSUER}'"))==1
            assert int(sql(db,f"SELECT count(*) FROM teams WHERE issuer='{ISSUER}'"))==1
            assert "portrait" not in events() and "unexpected" not in events()
            print("PASS Rust resumes .81 SID and reuses the same subject, inbox and team after reauthentication")
        with legacy(db,work,files,fix,host) as base:
            assert profile(newer)["id"]==uid
            assert profile(login("missing"))["id"]==uid and sql(db,group)==""
            print("PASS .81 rollback accepts new SID and removes the team grant via its own callback")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        fix=fixture()
        documents=dict(image=image(),settings=json.dumps(fix).encode())
        with private_peer(root,DOMAIN,MOCK,documents) as (host,events,mode):
            verify(db,root,fix,host,events)
