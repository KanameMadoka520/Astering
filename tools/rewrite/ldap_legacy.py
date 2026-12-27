"""Throwaway directory, .81 → Rust → .81 and an access revocation during a queued write."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import select
import subprocess as sp
from tempfile import TemporaryDirectory
import time

import requests

from ldap_peer import directory
from restore import compose, created, database, dump, lab, out, psql, restore, verify_lab
from traffic_http import BIN, config, sql


@contextmanager
def legacy(db,stage,flags):
    assert db in created
    files=stage/"files"
    os.chown(files,1000,1000)
    (stage/"ca.crt").chmod(0o444)
    env=stage/"settings.env"
    env.write_text("".join(f"ASTERING_{k}={v}\n" for k,v in flags.items()))
    container=out(*compose,"run","--rm","--pull","never","--no-deps","-d",
                  "--env-from-file",str(env),
                  "-v",str(files)+":/test","-e","ASTERING_FILES_BASEPATH=/test",
                  "-v",str(stage/"ca.crt")+":/test-ca.crt:ro","-e","SSL_CERT_FILE=/test-ca.crt",
                  "-e","ASTERING_DATABASE_DATABASE="+db,"baseline")
    try:
        base=f'http://{lab["address"](container)}:3456/api'
        lab["wait_for_service"](base)
        yield base
    finally:
        sp.run(["docker","stop","-t","6",container],stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=12)


@contextmanager
def fresh(db,stage,flags):
    env=config(db,stage/"files",**flags)
    env["ASTERING_AUTH_LDAP_CA_PEM_FILE"]=str(stage/"ca.crt")
    proc=sp.Popen([BIN],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    try:
        base="http://"+env["ASTERING_SERVICE_INTERFACE"]+"/api"
        lab["wait_for_service"](base)
        assert proc.poll() is None
        yield base
    finally:
        proc.terminate()
        proc.wait(timeout=12)


def call(base,route,user=None,data=None,status=200):
    with requests.Session() as session:
        session.trust_env=False
        if user:
            session.headers["Authorization"]="Bearer "+user
        response=session.request("POST" if data is not None else "GET",
            base+"/v2"+route,json=data,timeout=18,allow_redirects=False)
        assert response.status_code==status,(route,status,response.status_code)
        return response.json()


def login(base,credentials):
    return call(base,"/login",data=credentials)["token"]


@contextmanager
def hold(db,team):
    assert db in created and isinstance(team,int) and team>0
    client=sp.Popen([*psql,db],text=True,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.DEVNULL)
    try:
        client.stdin.write(f"BEGIN; SELECT id FROM teams WHERE id={team} FOR UPDATE;\n")
        client.stdin.flush()
        assert select.select([client.stdout],[],[],5)[0]
        assert client.stdout.readline().strip()==str(team)
        yield
    finally:
        client.communicate("ROLLBACK;\n",timeout=8)
        assert client.returncode==0


def blocked(db,count):
    # Wait until PostgreSQL confirms the request is actually blocked. A race
    # tested by sleeping before the HTTP request would sometimes prove nothing.
    q="""SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON l.pid=a.pid
         WHERE a.datname=current_database() AND NOT l.granted"""
    limit=time.monotonic()+5
    while time.monotonic()<limit:
        if int(sql(db,q))>=count:
            return
        time.sleep(.025)
    raise AssertionError(f"Expected {count} waiting requests")


def verify(db,work,settings,credentials):
    project="/projects/9"
    tasks=project+"/tasks"
    members="""SELECT t.id FROM teams t JOIN team_members m ON m.team_id=t.id
            WHERE t.issuer='ldap' AND NOT m.admin AND m.user_id="""
    with legacy(db,work,settings) as first:
        old=login(first,credentials)
        user=call(first,"/user",old)
        uid=user["id"]
        assert uid>0 and user["username"]==credentials["username"] and not user["is_admin"]
        summary=f"SELECT subject=username,default_project_id FROM users WHERE id={uid} AND issuer='ldap'"
        same,inbox=sql(db,summary).split("|")
        assert same=="t" and int(inbox)>0
        team=int(sql(db,members+str(uid)))
        assert sql(db,f"SELECT external_id LIKE 'cn=%' FROM teams WHERE id={team}")=="t"
        sql(db,f"INSERT INTO team_projects(team_id,project_id,permission,created,updated) VALUES({team},9,1,now(),now())")
        call(first,project,old)
        print("PASS .81 provisioned user and DN-mapped team with a write grant over certificate-verified LDAP")

    stable=settings|dict(AUTH_LDAP_ATTRIBUTE_ID="entryUUID")
    with fresh(db,work,stable) as base:
        assert call(base,"/user",old)["id"]==uid
        with ThreadPoolExecutor(max_workers=2) as pool:
            issued=list(pool.map(lambda _:login(base,credentials),range(2)))
        assert all(call(base,"/user",bearer)["id"]==uid for bearer in issued)
        assert sql(db,f"SELECT length(subject),default_project_id FROM users WHERE issuer='ldap'")==f"36|{inbox}"
        assert sql(db,"SELECT id,length(external_id) FROM teams WHERE issuer='ldap'")==f"{team}|36"
        assert sql(db,members+str(uid))==str(team)
        owner=issued[0]
        result=call(base,tasks,owner,dict(title="Authorized action"),201)
        task=result["id"]
        call(base,"/subscriptions/project/9",owner,{},201)
        print("PASS old SID, simultaneous migration to stable subject and team IDs, existing grant preserved")

    dropped=stable|dict(AUTH_LDAP_GROUPSYNCFILTER="(&(objectClass=groupOfNames)(cn=no-match))")
    with fresh(db,work,dropped) as base, ThreadPoolExecutor(max_workers=3) as pool:
        title="Uncommitted operation"
        with hold(db,team):
            removal=pool.submit(login,base,credentials)
            blocked(db,1)
            write=pool.submit(call,base,tasks,owner,dict(title=title),403)
            blocked(db,2)
            assert not (write.done() or removal.done())
        active=removal.result()
        write.result()
        for token in [old,*issued,active]:
            assert call(base,"/user",token)["id"]==uid
            call(base,project,token,status=403)
        assert not sql(db,members+str(uid))
        assert sql(db,f"SELECT count(*) FROM subscriptions WHERE user_id={uid} AND entity_id=9")=="0"
        assert sql(db,f"SELECT count(*) FROM tasks WHERE project_id=9 AND title='{title}'")=="0"
        print("PASS user-locked refresh removes access before a queued task creation and prunes the follow")

    with legacy(db,work,stable) as final:
        assert call(final,"/user",active)["id"]==uid
        returned=login(final,credentials)
        assert call(final,"/user",returned)["id"]==uid
        assert call(final,f"/tasks/{task}",returned)["title"]=="Authorized action"
        assert sql(db,members+str(uid))==str(team)
        assert sql(db,f"SELECT length(subject),default_project_id FROM users WHERE issuer='ldap'")==f"36|{inbox}"
        assert sql(db,"SELECT id,length(external_id) FROM teams WHERE issuer='ldap'")==f"{team}|36"
        print("PASS .81 accepts the new session and rebinds the existing team after reauthentication")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        (root/"files").mkdir()
        with directory(root) as (flags,credentials):
            verify(db,root,flags,credentials)
