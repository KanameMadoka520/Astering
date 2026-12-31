"""Legacy + Rust WebSockets against a private, disposable .81 synthetic lab."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import runpy
import select
import shutil
import subprocess
import time
import requests

here=Path(__file__).resolve().parent
drive=runpy.run_path(str(here.parent/"drive/interop.py"))
identity,sql,client=drive["identity"],drive["sql"],drive["client"]
issue=runpy.run_path(str(here.parent/"tokens/interop.py"))["issue"]
exchange=runpy.run_path(str(here.parent/"shares/interop.py"))["exchange"]


class Peer:
    def __init__(self,address):
        self.address=address
        self.buffer=b""

    def __enter__(self):
        url=self.address.replace("http://","ws://",1)
        self.process=subprocess.Popen(
            [shutil.which("node"),here/"peer.mjs",url],env={},
            stdin=subprocess.PIPE,stdout=subprocess.PIPE)
        try:
            assert self.receive()=={"opened":True}
            return self
        except BaseException:
            self.__exit__()
            raise

    def send(self,**frame):
        self.process.stdin.write(json.dumps(frame).encode()+b"\n")
        self.process.stdin.flush()

    def receive(self,wait=5):
        deadline=time.monotonic()+wait
        while b"\n" not in self.buffer:
            remaining=deadline-time.monotonic()
            if remaining<=0 or not select.select([self.process.stdout],[],[],remaining)[0]:
                if wait==5: raise AssertionError("missing socket response")
                return None
            b=os.read(self.process.stdout.fileno(),65536)
            assert b,"connection lost before expected message"
            self.buffer+=b
        raw,self.buffer=self.buffer.split(b"\n",1)
        return json.loads(raw)

    def auth(self,token):
        self.send(action="auth",token=token)
        assert self.receive()=={"action":"auth.success","success":True}

    def barrier(self):
        self.send(action="subscribe",event="barrier")
        assert self.receive()=={"event":"barrier","error":"invalid_event"}

    def listen(self,token,*events):
        self.auth(token)
        for event in events:
            self.send(action="subscribe",event=event)
        self.barrier()

    def __exit__(self,*args):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdout.close()


def http_upgrade(base,path,origin):
    headers={"Upgrade":"websocket","Connection":"Upgrade","Sec-WebSocket-Version":"13",
             "Sec-WebSocket-Key":"dGhlIHNhbXBsZSBub25jZQ==","Origin":origin}
    with requests.Session() as session:
        session.trust_env=False
        with session.get(base+path,headers=headers,timeout=5,allow_redirects=False,stream=True) as result:
            return result.status_code


def migrate(action):
    assert sql("SELECT current_database()")=="identity"
    migration=identity["ROOT"]/"server/migrations"/f"0004_realtime.{action}.sql"
    sql("BEGIN;\n"+migration.read_text()+"\nCOMMIT;")


@contextmanager
def installed():
    before=sql("SELECT to_regprocedure('astering_realtime_signal()') IS NOT NULL")
    if before=="f":
        migrate("up")
    try:
        yield before=="f"
    finally:
        if before=="f":
            migrate("down")
            assert sql("SELECT to_regprocedure('astering_realtime_signal()') IS NULL")=="t"


def auth_checks(go,server,records):
    (_,login,token,_),(_,_,peer,_)=records
    different,_=identity["pair"](identity["call"](server,"/v2/login",data=login))
    for base in [go,server]:
        for version in [1,2]:
            with Peer(f"{base}/v{version}/ws") as stream:
                stream.send(action="subscribe",event="notification.created")
                assert stream.receive()=={"error":"auth_required"}
                if version==1:
                    stream.listen(token,"notification.created","timer.created","ai.connections.changed")
                else:
                    requested=["notification.created","ai.connections.changed"]
                    stream.send(action="auth",token=token,initial_events=requested)
                    receipt={"action":"auth.success","success":True}
                    if base==server: receipt["subscribed"]=sorted(requested)
                    assert stream.receive()==receipt
                    if base==go:
                        for event in requested: stream.send(action="subscribe",event=event)
                        stream.barrier()
                stream.auth(token)
                stream.send(action="auth",token=different if version==1 else peer)
                assert stream.receive()=={"error":"invalid_token"}
    print("ok • both .81 endpoints and both Rust endpoints authenticate, require auth, reject a different SID or user, and support renewal")
    with Peer(server+"/v2/ws") as stream:
        stream.send(action="auth",token=token,initial_events=["notification.created","*"])
        assert stream.receive()=={"closed":1008}
    print("ok • .81 ignores first-frame subscriptions, Rust acknowledges them and rejects an unknown mixed set")
    owner=client(server,token)
    p=owner("/projects",body={"title":"QA credential separation"},code=201).json()["id"]
    link=exchange(server,owner(f"/projects/{p}/shares",body={"permission":2},code=201).json())
    key=issue(owner,{"notifications":["read_all"]})["token"]
    for token in [key,link,"invalid"]:
        with Peer(server+"/v2/ws") as stream:
            stream.send(action="auth",token=token)
            assert stream.receive()=={"error":"invalid_token"}
    assert http_upgrade(server,"/v2/ws","https://cross-origin.example.test")==403
    assert http_upgrade(server,"/v2/ws?token=forbidden",identity["ORIGIN"])==403
    print("ok • cross-origin and query credentials denied, no link or scoped-key socket identity")


def delivery(server,other,records):
    (uid,_,token,_),(rid,login,peer,_)=records
    author,reader=client(other,token),client(server,peer)
    pid=author("/projects",body={"title":"QA events"},code=201).json()["id"]
    project=f"/projects/{pid}"
    author(project+"/users",body={"permission":1,"username":login["username"]},code=201)
    reader(f"/subscriptions/project/{pid}",method="POST",code=201)
    with Peer(server+"/v2/ws") as first,Peer(other+"/v1/ws") as second,Peer(server+"/v2/ws") as unrelated:
        # No separate subscribe or client-to-server barrier on the first
        # connection. The first write after the receipt must reach it.
        events=["notification.created","ai.connections.changed","ai.preferences.changed"]
        second.listen(peer,*events)
        unrelated.listen(token,*events)
        first.send(action="auth",token=peer,initial_events=events)
        assert first.receive()=={"action":"auth.success","success":True,"subscribed":sorted(events)}
        task=author(project+"/tasks",body={"title":"Only once"},code=201).json()["id"]
        payload=first.receive()
        assert second.receive()==payload
        assert payload["event"]=="notification.created"
        notice=payload["data"]
        assert notice["notification"]["task"]["id"]==task
        assert notice==reader("/notifications").json()["items"][0]
        assert unrelated.receive(.25) is None
        print("ok • committed task event across two Rust processes equals the private REST projection")
        nid=int(notice["id"])
        sql(f"SELECT pg_notify('astering_live_v1','n:{rid}:{nid}');SELECT pg_notify('astering_live_v1','n:{uid}:{nid}')")
        for stream in [first,second,unrelated]: assert stream.receive(.2) is None
        sql(f"""BEGIN; INSERT INTO notifications(notifiable_id,name,notification,created,project_id)
                 VALUES({rid},'rollback','{{}}',NOW(),{pid}); ROLLBACK;""")
        assert first.receive(.2) is None
        first.send(action="unsubscribe",event="notification.created")
        first.barrier()
        task=author(project+"/tasks",body={"title":"Only the second"},code=201).json()["id"]
        assert second.receive()["data"]["notification"]["task"]["id"]==task
        assert first.receive(.2) is None
        print("ok • duplicate and misaddressed hints, rolled-back inserts and unsubscribed deliveries are ignored")
        first.send(action="subscribe",event="notification.created")
        first.barrier()
        author(project+"/users/"+login["username"],method="DELETE",code=204)
        sql(f"""INSERT INTO notifications(notifiable_id,name,notification,created,project_id)
                VALUES({rid},'hidden','{{"value":"not accessible"}}',NOW(),{pid})""")
        for stream in [first,second]: assert stream.receive(.2) is None
        assert not reader("/notifications").json()["items"]
        print("ok • current project access is required even if a stale notification remains in the database")
        operator=client(server,token)
        profile={"connections":[{"id":"chat","name":"Share","model":"lab","api_key":"synthetic-unused",
                    "kind":"chat","base_url":"https://synthetic.example.test/v1"}],"assistant":"chat"}
        version=operator("/ai/settings",body=profile).json()["share_controls"][0]["version"]
        owner_edit={"event":"ai.preferences.changed","data":{"user_id":uid}}
        assert unrelated.receive()==owner_edit
        shares="/ai/connection-shares"
        operator(shares,body={"connection_id":"chat","version":version,"days":0,"allow_automations":False,
                               "recipients":[{"id":rid,"username":login["username"]}]},code=201)
        expected={"event":"ai.connections.changed","data":{"user_id":rid}}
        for stream in [first,second]: assert stream.receive()==expected
        granted=reader("/ai/settings").json()["shared_connections"][0]["id"].removeprefix("shared-")
        update={"event":"ai.preferences.changed","data":{"user_id":rid}}
        profile["connections"][0]["name"]="Renamed"
        operator("/ai/settings",body=profile)
        for stream in [first,second]: assert stream.receive()==update
        assert unrelated.receive()==owner_edit
        assert reader("/ai/settings").json()["shared_connections"][0]["name"]=="Renamed"
        profile["connections"][0]["model"]="updated-model"
        operator("/ai/settings",body=profile)
        for stream in [first,second]: assert stream.receive()==update
        assert unrelated.receive()==owner_edit
        current=reader("/ai/settings").json()["shared_connections"][0]
        assert current["model"]=="updated-model" and current["id"]=="shared-"+granted
        operator(shares+"/"+granted,method="DELETE",code=204)
        for stream in [first,second]: assert stream.receive()==expected
        assert unrelated.receive(.2) is None
        print("ok • AI grant, rename, model update and removal send account-scoped hints without connection details")


def revoke(server,records):
    (_,_,_,_),(uid,login,token,_)=records
    other,cookie=identity["pair"](identity["call"](server,"/v2/login",data=login))
    with Peer(server+"/v2/ws") as a,Peer(server+"/v1/ws") as b:
        a.auth(token)
        b.auth(other)
        renewed,_=identity["pair"](identity["call"](server,"/v2/user/token/refresh",data={},cookie=cookie))
        b.auth(renewed)
        identity["call"](server,"/v2/logout",token=token,data={})
        assert a.receive()=={"closed":1008}
        b.barrier()
        sql(f"UPDATE users SET status=2 WHERE id={uid}")
        try:
            assert b.receive()=={"closed":1008}
        finally:
            sql(f"UPDATE users SET status=0 WHERE id={uid}")
    print("ok • logout only disconnects the revoked SID and disabling the account disconnects remaining devices")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        accounts=[drive["acl"]["register"](base) for _ in range(2)]
        with installed() as added:
            if added:assert http_upgrade(base,"/v2/ws",identity["ORIGIN"])==503
            # .81 shares the 10/minute source budget between login and WS.
            # Exercise invalid handshakes separately from the healthy replicas.
            with drive["local_server"](0) as (edge,_):
                auth_checks(go,edge,accounts)
            with drive["local_server"](accounts[0][0]) as (first,_), drive["local_server"](0) as (second,_):
                delivery(first,second,accounts)
                revoke(first,accounts)
        print("ok • realtime migration round-trip complete")
