"""Run only with tools/rewrite/lab run after building the local Rust application."""
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import runpy
import secrets
import socket
import subprocess
import tempfile
import time

identity = runpy.run_path(str(Path(__file__).resolve().parents[3] / "identity/tests/interop.py"))
call = identity['call']
pair = identity['pair']


def sql(statement):
    return identity["output"](*identity['COMPOSE'], "exec", "-T", "db", "psql", "-X",
                              "-v", "ON_ERROR_STOP=1", "-U", "lab", "-d", "identity",
                              "-qAtc", statement)


@contextmanager
def privileged_server(operators, usage_reader):
    # The caller uses identity.servers() to verify DB, internal network and app.
    assert sql("SELECT current_database()") == "identity"
    binary = identity["ROOT"] / "server/target" / os.environ.get(
        "ASTERING_TEST_PROFILE", "debug") / "astering"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        listen = f"127.0.0.1:{sock.getsockname()[1]}"
    with tempfile.TemporaryDirectory() as temp:
        ai = Path(temp) / ".tcymc-ai"
        folder = ai / "conversations" / str(usage_reader)
        (folder / "attachments").mkdir(parents=True)
        (ai / f"{usage_reader}.enc").write_bytes(b"abcd")
        (folder / ".mcp-settings").write_bytes(b"xy")
        (folder / ".automations.enc").write_bytes(b"xyz")
        (folder / "c7a6ea2c-e3ee-4618-b16b-7293015071d9.enc").write_bytes(b"12345")
        (folder / "unrelated.enc").write_bytes(b"skip")
        (folder / "attachments" / ("ab"*32 + ".enc")).write_bytes(b"1234567")
        (folder.parent / str(operators[1])).symlink_to(folder)
        env = {
            "ASTERING_USAGE_ADMIN_IDS": str(usage_reader),
            "DATABASE_URL": f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity",
            "ASTERING_SERVICE_SECRET": os.environ["LAB_SECRET"],
            "ASTERING_FILES_BASEPATH": temp,
            "ASTERING_SERVICE_INTERFACE": listen,
            "ASTERING_SERVICE_PUBLICURL": identity['ORIGIN'] + "/",
            "ASTERING_SUPERADMIN_IDS": ",".join(str(int(uid)) for uid in operators),
        }
        server = subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL)
        try:
            base = f"http://{listen}/api"
            identity["wait_for_service"](base)
            assert server.poll() is None
            yield base
        finally:
            server.terminate()
            server.wait(timeout=15)


def register(server):
    username = "acl-" + secrets.token_hex(7)
    login = dict(username=username, password=secrets.token_hex(16))
    uid = call(server, "/v2/register", data={**login, "email": username+"@example.test"}, code=201).json()["id"]
    token, cookie = pair(call(server, "/v2/login", data=login))
    return int(uid), login, token, cookie


def grants(go, base, accounts):
    (_, _, owner, _), (uid, login, member, _), (_, other_login, other, _) = accounts
    name = login["username"]
    p = call(base, "/v2/projects", token=owner, data={"title": "工序"}, code=201).json()["id"]
    parent = f"/v2/projects/{p}"
    child = call(base, "/v2/projects", token=owner, data={
        "title": "工序分段", "parent_project_id": p}, code=201).json()["id"]
    cp = f"/v2/projects/{child}"
    user = parent + "/users/" + name
    task = call(base, cp+"/tasks", token=owner, data={"title": "子任务"}, code=201).json()["id"]
    call(base, cp, token=member, code=403)
    assert not call(base, "/v2/users", token=member).json()["items"]
    exact = call(base, "/v2/users?q="+name, token=other).json()["items"]
    assert len(exact) == 1 and exact[0]["id"] == uid and "email" not in exact[0]
    call(base, parent+"/users", token=other, data={"username": name, "permission": 2}, code=403)
    call(base, parent+"/users", token=owner, data={"username": name, "permission": 4}, code=400)
    direct = call(base, parent+"/users", token=owner, data={"username": name, "permission": 0}, code=201)
    assert direct.json()["permission"] == 0
    call(base, parent+"/users", token=owner, data={"username": name, "permission": 1}, code=409)
    for server in (go, base):
        assert call(server, cp, token=member).json()["max_permission"] == 0
        assert call(server, parent+"/users", token=owner).json()["items"][0]["id"] == uid
    call(base, cp+"/tasks", token=member, data={"title": "拒绝"}, code=403)
    call(base, user, method="PUT", token=member, data={"permission": 2}, code=403)
    call(base, user, method="PUT", token=owner, data={"permission": 1})
    call(base, cp+"/tasks", token=member, data={"title": "允许"}, code=201)
    print("ok • inherited user sharing, old/new data, directory privacy, deny escalation and read-only writes")
    tid = call(base, "/v2/teams", token=owner, data={"name": "协作组"}, code=201).json()["id"]
    team = f"/v2/teams/{tid}"
    entry = team+"/members/"+name
    call(base, team, token=other, code=403)
    assert not call(base, "/v2/teams", token=other).json()["items"]
    assert call(base, "/v2/teams", token=owner).json()["items"][0]["id"] == tid
    call(base, team, token=owner, method="PUT", data={"name": "资料组"})
    call(base, team, token=owner, method="PATCH", data={"description": "技术资料"})
    call(base, team+"/members", token=owner, data={"username": name}, code=201)
    call(base, team+"/members", token=member, data={"username": other_login["username"]}, code=403)
    call(base, entry+"/admin", token=member, data={}, code=403)
    call(base, team+"/members/"+other_login["username"], token=member, method="DELETE", code=403)
    assert call(base, entry+"/admin", token=owner, data={}).json()["admin"]
    assert not call(base, entry+"/admin", token=member, data={}).json()["admin"]
    owner_name = accounts[0][1]["username"]
    call(base, team+"/members/"+owner_name+"/admin", token=owner, data={}, code=400)
    for server in (go, base):
        info = call(server, team, token=member).json()
        assert len(info["members"]) == 2 and info["name"] == "资料组"
        assert not any("email" in m for m in info["members"])
    grant = parent+f"/teams/{tid}"
    call(base, parent+"/teams", token=owner, data={"team_id": tid, "permission": 2}, code=201)
    call(base, parent+"/teams", token=owner, data={"team_id": tid, "permission": 1}, code=409)
    assert call(base, cp, token=member).json()["max_permission"] == 2
    assert len(call(base, parent+"/users/search", token=member).json()["items"]) == 2
    call(base, parent+"/users", token=owner, data={"username": other_login["username"]}, code=201)
    hidden = call(base, parent+"/teams", token=other).json()["items"][0]
    assert not hidden["name"] and not hidden["members"]
    assert name not in call(base, parent+"/teams", token=other).text
    call(base, grant, method="PUT", token=owner, data={"permission": 0})
    assert call(base, cp, token=member).json()["max_permission"] == 1
    print("ok • team CRUD, last administrator, private team redaction and combined grant precedence")
    sql(f"""INSERT INTO task_assignees(task_id,user_id,created) VALUES({task},{uid},now());
        INSERT INTO subscriptions(entity_type,entity_id,user_id,created)
        VALUES(2,{child},{uid},now()),(3,{task},{uid},now());
        INSERT INTO webhooks(project_id,target_url,events,created_by_id,created,updated)
        VALUES({child},'https://example.invalid','[]',{uid},now(),now())""")

    def usage():
        return sql(f"""SELECT (SELECT COUNT(*) FROM task_assignees WHERE task_id={task} AND user_id={uid})+
          (SELECT COUNT(*) FROM subscriptions WHERE user_id={uid} AND
          ((entity_type=2 AND entity_id={child}) OR (entity_type=3 AND entity_id={task})))+
          (SELECT COUNT(*) FROM webhooks WHERE project_id={child} AND created_by_id={uid})""")
    call(base, user, method="DELETE", token=owner, code=204)
    assert call(base, cp, token=member).json()["max_permission"] == 0
    assert usage() == "4"
    call(base, entry, method="DELETE", token=member, code=204)
    assert usage() == "0"
    call(base, cp, token=member, code=403)
    call(base, team+"/members/"+owner_name, method="DELETE", token=owner, code=400)
    call(base, grant, method="DELETE", token=owner, code=204)
    call(base, team, method="DELETE", token=owner, code=204)
    assert not call(base, "/v2/teams", token=owner).json()["items"]
    print("ok • last-path ACL loss cleans inherited assignments, task/project subscriptions and webhooks")


def admin(go, base, accounts):
    (op, admin_login, operator, _), (uid, login, user, cookie), (second, _, protected, _) = accounts
    path = "/v2/system/accounts"
    assert not call(base, path+"/access", token=operator).json()["can_manage_accounts"]
    with privileged_server([op, second], uid) as site:
        change = path+f"/{uid}/status"
        revoke = path+f"/{uid}/revoke-access"
        data = {"confirm_username": login["username"], "expected_status": 0, "status": 2,
                "reason": "  scheduled hold  "}
        assert call(site, path+"/access", token=operator).json()["can_manage_accounts"]
        call(site, change, token=user, data=data, code=403)
        call(site, path+"/events", token=user, code=403)
        for who in (op, second):
            call(site, path+f"/{who}/status", token=operator, data=data, code=403)
        call(site, change, token=operator, data={**data, "confirm_username": admin_login["username"]}, code=409)
        call(site, change, token=operator, data={**data, "expected_status": 2}, code=409)
        call(site, change, token=operator, data={**data, "status": 1}, code=422)
        for value in ["is_admin=true", "status=1", "status=3", "deletion_scheduled_at=now()"]:
            sql(f"UPDATE users SET is_admin=false,status=0,deletion_scheduled_at=NULL WHERE id={uid};"
                f"UPDATE users SET {value} WHERE id={uid}")
            call(site, change, token=operator, data=data, code=403)
        sql(f"UPDATE users SET deletion_scheduled_at=NULL WHERE id={uid}")
        events = path+f"/events?target_id={uid}"
        assert call(site, events, token=operator).json()["total"] == 0
        call(site, "/v2/user", token=user)
        bot = int(sql(f"""INSERT INTO users(username,bot_owner_id,created,updated) VALUES
            ('bot-{secrets.token_hex(6)}',{uid},now(),now()) RETURNING id"""))
        sql(f"""INSERT INTO api_tokens(owner_id,title,permissions,created,expires_at)
              SELECT id,'testing','{{}}',now(),now()+interval '1 hour' FROM users WHERE id IN({uid},{bot});
            INSERT INTO sessions(id,user_id,token_hash,last_active,created)
              VALUES('bot-{bot}',{bot},'dummy',now(),now());
            INSERT INTO oauth_codes(user_id,code,expires_at,client_id,redirect_uri,code_challenge,code_challenge_method,created)
              VALUES({uid},'test-{uid}',now(),'dummy','','','','now')""")
        call(site, path+f"/{bot}/revoke-access", token=operator,
             data={"confirm_username": "anything"}, code=403)
        usage_path = "/v2/system/usage/users"
        assert not call(site, "/v2/system/usage/access", token=operator).json()["can_view_usage"]
        assert call(site, "/v2/system/usage/access", token=user).json()["can_view_usage"]
        call(site, usage_path, token=operator, code=403)
        call(site, path, token=user, code=403)
        query = "?q="+login["username"]+"&sort_by=ai_bytes&order_by=desc"
        report = call(site, usage_path+query, token=user).json()
        stats = report["items"][0]
        assert stats["ai_scan_complete"] and stats["ai_bytes"] == 21 and stats["ai_conversations"] == 1
        assert stats["tasks_created"] == 1 and stats["projects_owned"] >= 1
        assert not {"sessions","api_tokens","is_superadmin","email","password","secret"} & set(stats)
        assert not report["overview"]["snapshot_complete"] and report["overview"]["ai_bytes"] == 21
        managed = call(site, path+query, token=operator).json()["items"][0]
        assert managed["sessions"] == 2 and managed["api_tokens"] == 2 and managed["bots"] == 1
        assert managed["is_usage_admin"] and managed["can_change_status"] and not managed["is_superadmin"]
        assert call(site, path+"?role=usage_admin", token=operator).json()["total"] == 1
        assert not call(site, path+"?q="+accounts[2][1]["username"], token=operator).json()["items"][0]["ai_scan_complete"]
        print("ok • distinct operator/usage roles, bounded metadata counters, canonical filenames, no symlink traversal")
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(call, site, change, token=operator, data=data) for _ in range(2)]
        successes = [job.result().json() for job in jobs if not job.exception()]
        assert len(successes) == 1 and sum("received 409" in str(job.exception()) for job in jobs) == 1
        assert successes[0]["revoked_sessions"] == 2 and successes[0]["revoked_api_tokens"] == 2
        assert sql(f"SELECT count(*) FROM oauth_codes WHERE user_id={uid}") == "0"
        call(site, "/v2/user", token=user, code=401)
        disabled = call(site, path+query+"&status=disabled", token=operator).json()["items"][0]
        assert disabled["sessions"] == 0 and disabled["api_tokens"] == 0 and disabled["status"] == 2
        call(go, "/v2/user", token=user, code=412)
        call(site, "/v2/user/token/refresh", cookie=cookie, data={}, code=401)
        call(site, change, token=operator, data={**data, "status": 0, "expected_status": 2})
        # A concurrently running .81 process caches a positive SID for 30s.
        # Never roll back by resuming that process. Rust has no such window.
        time.sleep(31)
        call(go, "/v2/user", token=user, code=401)
        call(site, "/v2/user", token=user, code=401)
        fresh, _ = pair(call(site, "/v2/login", data=login))
        call(site, revoke, token=operator, data={"confirm_username": login["username"]})
        call(site, "/v2/user", token=fresh, code=401)
        call(site, "/v2/user", token=protected)
        log = call(site, events, token=operator).json()
        assert log["total"] == 3 and log["items"][0]["action"] == "access_revoked"
        assert log["items"][-1]["reason"] == "scheduled hold"
        assert log["items"][-1]["id"] == successes[0]["event_id"]
        assert call(site, events+"&page=4&per_page=1", token=operator).json()["items"] == []
        print("ok • operator grant, protected accounts, concurrent state transitions, user/bot revocation, .81 SID and audit")


if __name__ == "__main__":
    with identity["servers"]() as (go, rust):
        accounts = [register(rust) for _ in range(3)]
        grants(go, rust, accounts)
        admin(go, rust, accounts)
