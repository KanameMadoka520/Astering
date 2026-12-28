"""Synthetic .81 default and Astering with all optional modules disabled."""
import os
from pathlib import Path
import runpy
import secrets
import sys
from tempfile import TemporaryDirectory

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root.parents[3]/"tools/rewrite"))
from restore import database, dump, old as previous, restore, verify_lab
from traffic_http import candidate, sql as query

tokens=runpy.run_path(str(root/"tokens/interop.py"))
drive=tokens["drive"]
client,issue=tokens["client"],tokens["issue"]
exchange=runpy.run_path(str(root/"shares/interop.py"))["exchange"]


def checks(db,files,go,base,records):
    def sql(statement):
        return query(db,statement)
    (uid,_,token,_),(_,_,peer,_)=records
    owner,old=client(base,token),client(go,token)
    p=owner("/projects",body={"title":"QA times"},code=201).json()["id"]
    task=owner(f"/projects/{p}/tasks",body={"title":"QA timer"},code=201).json()["id"]
    link=exchange(base,owner(f"/projects/{p}/shares",body={"permission":2},code=201).json())
    note=secrets.token_hex(16)
    assert sql("SELECT current_database()")==db
    assert owner("/info").json()["astering_modules"] == []
    entry=int(sql(f"""INSERT INTO time_entries (task_id,user_id,comment,start_time,created,updated)
       VALUES({task},{uid},'{note}',now(),now(),now()) RETURNING id""").splitlines()[0])
    def before():
        return sql(f"""SELECT count(*),count(end_time),bool_and(comment='{note}'),max(id) FROM time_entries WHERE user_id={uid}""")
    initial=before()
    routes=[
        ("GET",f"/projects/{p}/time-entries"),
        ("GET",f"/tasks/{task}/time-entries"),
        ("GET","/time-entries"),
        ("POST","/time-entries"),
        ("GET",f"/time-entries/{entry}"),
        ("PUT",f"/time-entries/{entry}"),
        ("PATCH",f"/time-entries/{entry}"),
        ("DELETE",f"/time-entries/{entry}"),
        ("POST","/time-entries/timer/stop"),
    ]
    grants={"time_entries":["read_all","create","read_one","update","delete","timer_stop"],
            "tasks":["time_entries","read_one"],"projects":["time_entries"]}
    def denied(visitor,expected=404):
        for method,path in routes:
            result=visitor(path,method=method,body={} if method in ("PATCH","PUT","POST") else None,code=expected)
            assert note not in result.text
    try:
        for host in (go,base):
            denied(client(host,None),401)
            denied(client(host,token))
            denied(client(host,peer))
            denied(client(host,link))
        print("ok • nine .81 routes deny anonymous, owner, other user and administrator link without exposing prior data")
        for visitor in [owner,old]:
            assert not visitor("/info").json().get("enabled_pro_features")
            catalog=visitor("/routes").json()
            for group in [catalog,catalog["projects"],catalog["tasks"]]:
                assert "time_entries" not in group
            assert "time_entries_count" not in visitor(f"/tasks/{task}?expand=time_entries_count").json()
            items=visitor(f"/projects/{p}/tasks?expand=time_entries_count").json()["items"]
            assert items and all("time_entries_count" not in item for item in items)
        print("ok • /info, /routes, task and project list expansions omit unavailable capabilities and counts")
        for source,target in [(owner,go),(old,base)]:
            credential=issue(source,grants)["token"]
            visitor=client(target,credential)
            denied(visitor)
            assert "time_entries_count" not in visitor(f"/tasks/{task}?expand=time_entries_count").json()
            denied(client(target,issue(source,{"tasks":["read_one"]})["token"]),401)
        print("ok • .81 and Rust round-trip dormant scoped keys, rejecting the wrong scope and keeping tracking disabled")
        sql(f"UPDATE users SET is_admin=true WHERE id={uid}")
        try:
            denied(old)
            denied(owner)
            with candidate(db,files,MODULES="none",SUPERADMIN_IDS=str(uid)) as operator:
                denied(client(operator+"/api",token))
        finally:
            sql(f"UPDATE users SET is_admin=false WHERE id={uid}")
        print("ok • neither instance admin nor deployment operator grants tracking")
        assert before()==initial
        print("ok • no running timer stopped, mutated or leaked during all denials")
    finally:
        sql(f"DELETE FROM time_entries WHERE user_id={uid} AND id={entry}")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("a") as db:
        archive=Path(work)/"base"
        restore(db,archive,dump("reference",archive))
        store=Path(work)/"files"
        store.mkdir()
        with previous(db,store) as go, candidate(
            db,store,MODULES="none",SERVICE_ENABLEREGISTRATION="true"
        ) as server:
            base=server+"/api"
            accounts=[drive["acl"]["register"](base) for _ in range(2)]
            checks(db,store,go,base,accounts)
