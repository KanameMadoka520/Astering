"""Unlicensed .81 interoperability only. Never set or emulate a license."""
from pathlib import Path
import runpy
import secrets

root=Path(__file__).resolve().parents[1]
tokens=runpy.run_path(str(root/"tokens/interop.py"))
drive=tokens["drive"]
identity,client,issue,sql=tokens["identity"],tokens["client"],tokens["issue"],tokens["sql"]
exchange=runpy.run_path(str(root/"shares/interop.py"))["exchange"]


def checks(go,base,records):
    (uid,_,token,_),(_,_,peer,_)=records
    owner,old=client(base,token),client(go,token)
    p=owner("/projects",body={"title":"QA times"},code=201).json()["id"]
    task=owner(f"/projects/{p}/tasks",body={"title":"QA timer"},code=201).json()["id"]
    link=exchange(base,owner(f"/projects/{p}/shares",body={"permission":2},code=201).json())
    note=secrets.token_hex(16)
    assert sql("SELECT current_database()")=="identity"
    # Historical content must be inert under the free build even if present
    # after migration. No manipulation of validation state, cached or live.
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
        print("ok • .81 and Rust round-trip dormant scoped keys, rejecting the wrong scope and enforcing the license gate")
        sql(f"UPDATE users SET is_admin=true WHERE id={uid}")
        try:
            denied(old)
            denied(owner)
            with drive["local_server"](uid) as (operator,_):
                denied(client(operator,token))
        finally:
            sql(f"UPDATE users SET is_admin=false WHERE id={uid}")
        print("ok • neither instance admin nor deployment operator grants tracking")
        assert before()==initial
        print("ok • no running timer stopped, mutated or leaked during all denials")
    finally:
        sql(f"DELETE FROM time_entries WHERE user_id={uid} AND id={entry}")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        accounts=[drive["acl"]["register"](base) for _ in range(2)]
        checks(go,base,accounts)
