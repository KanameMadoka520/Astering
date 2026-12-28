"""Local credential activity. Force failures at transaction commit so
a successful statement cannot stand in for durable issuance or revocation.
Only disposable data and loopback servers are used.
"""
from collections import Counter
import json
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
import os
import time

from restore import created, database, dump, restore, verify_lab
from traffic_http import candidate, login, request, sql

API = "/api/v2"


@contextmanager
def deny_commit(db, table, action):
    assert db in created and table in {"sessions", "api_tokens", "users"}
    assert action in {"INSERT", "UPDATE", "DELETE"}
    sql(db, f"""CREATE CONSTRAINT TRIGGER reject_transaction AFTER {action} ON {table}
                DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE PROCEDURE reject_transaction()""")
    try:
        yield
    finally:
        sql(db, f"DROP TRIGGER reject_transaction ON {table}")


def check(db, work):
    assert db in created
    sql(db, """CREATE FUNCTION reject_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN RAISE EXCEPTION 'intentional transaction rejection'; END;
                $$""")
    files = work / "files"
    files.mkdir()
    target = work / "restricted" / "audit.log"
    # traffic_http.candidate builds a minimal environment, never inheriting
    # the operator's secrets or service destinations. Use only loopback.
    with candidate(db, files, AUDIT_ENABLED="1", AUDIT_LOGFILE=str(target),
                   SERVICE_ENABLEREGISTRATION="true", RATELIMIT_NOAUTHLIMIT="50") as base:
        def call(path, code=200, **options):
            return request(base, API + path, code, **options)
        def size(table):
            assert table in {"sessions", "api_tokens"}
            return int(sql(db, "SELECT count(*) FROM " + table))
        for name in ("mapper", "unknown-" + uuid4().hex):
            call("/login", 403, data={"username": name, "password": uuid4().hex})
        session_count = size("sessions")
        with deny_commit(db, "sessions", "INSERT"):
            login(base, 500)
        assert size("sessions") == session_count
        sid = login(base)
        assert size("sessions") == session_count + 1
        with deny_commit(db, "sessions", "DELETE"):
            call("/logout", 500, data={}, token=sid)
        call("/user", token=sid)
        print("PASS failed logins, new SID, rejected session insert and logout rollback")

        body = {"title": "Synthetic credential",
                "permissions": {"mcp": ["access"], "tasks": ["read_one"],
                                "other": ["user", "logout"]},
                "expires_at": (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()}
        before = size("api_tokens")
        with deny_commit(db, "api_tokens", "INSERT"):
            call("/tokens", 500, data=body, token=sid)
        assert size("api_tokens") == before
        key = call("/tokens", 201, data=body, token=sid).json()
        secret = key["token"]
        revoke = "/tokens/" + str(key["id"])
        with deny_commit(db, "api_tokens", "DELETE"):
            call(revoke, 500, method="DELETE", token=sid)
        call("/token/test", token=secret)
        call("/user", token=secret)
        call("/tasks", 401, token=secret)
        call("/logout", data={}, token=secret)
        call("/user", token=sid)
        print("PASS token issue and revoke rollback, scope denial and cookie-only key logout")

        project = call("/projects", 201, token=sid, data={"title": "Synthetic scope"}).json()["id"]
        task = call(f"/projects/{project}/tasks", 201, token=sid, data={"title": "One task"}).json()["id"]
        def command(item):
            return {"jsonrpc": "2.0", "id": item, "method": "tools/call",
                    "params": {"name": "tasks_read", "arguments": {"task": item, "fields": ["title"]}}}
        batch = [command(task), command(task + 1000000)]
        result = call("/mcp", token=secret, data=batch).json()
        assert result[0]["result"]["structuredContent"] == {"title": "One task"}
        assert result[1]["result"]["isError"]
        call(revoke, 204, method="DELETE", token=sid)
        call("/mcp", 401, token=secret, data=batch)
        call("/user", 401, token=secret)
        print("PASS MCP mixed batch, committed key revocation, subsequent requests rejected")

        install = "/user/client/notifications/token"
        snapshot = "/client/notifications/snapshot"
        device = {"installation_id": str(uuid4()), "device_name": "Test phone"}
        old = call(install, 201, token=sid, data=device).json()["token"]
        with deny_commit(db, "api_tokens", "DELETE"):
            call(install, 500, token=sid, data=device)
        assert size("api_tokens") == before + 1
        call(snapshot, token=old)
        call("/mcp", 403, token=old, data=batch)
        new = call(install, 201, token=sid, data=device).json()["token"]
        call(snapshot, 401, token=old)
        call(snapshot, token=new)
        call("/logout", data={}, token=sid)
        call("/user", 401, token=sid)
        call("/logout", 401, data={}, token=sid)
        print("PASS notification rotation rollback and success, device-only access, SID invalidation")
        accounts(db, call)
    counts = verify_journal(target, [sid, secret, old, new, "Synthetic credential", "Test phone",
                                     "One task", "Synthetic scope", "mapper", "@example.test"])
    for action in ("auth.login.failed", "auth.login.succeeded", "auth.api_token.used",
                   "auth.api_token.issued", "auth.api_token.revoked"):
        assert counts[action] > 0, (action, counts)
    for action, expected in (("user.created", 2), ("user.data_export.requested", 1),
                             ("bot.status.changed", 2), ("auth.logout", 1)):
        assert counts[action] == expected, (action, counts)
    print("PASS private audit file, redacted action records and no events for rolled back actions")


def verify_journal(target, excluded):
    assert target.is_file() and not target.is_symlink() and target.stat().st_mode & 0o777 == 0o600
    raw = target.read_text()
    assert all(value and value not in raw for value in excluded)
    entries = [json.loads(row) for row in raw.splitlines()]
    assert entries and len({row["event_id"] for row in entries}) == len(entries)
    for row in entries:
        assert row["timestamp"] and row["action"] and row["outcome"] in ("success", "failure")
        assert set(row) <= {"timestamp", "action", "outcome", "actor", "target",
                            "source", "metadata", "reason", "event_id"}
    return Counter(row["action"] for row in entries)


def accounts(db, call):
    assert db in created
    name = "test" + uuid4().hex[:12]
    password = uuid4().hex
    signup = {"username": name, "password": password, "email": name + "@example.test"}
    with deny_commit(db, "users", "INSERT"):
        call("/register", 500, data=signup)
    assert not sql(db, f"SELECT id FROM users WHERE username='{name}'")
    uid = call("/register", 201, data=signup).json()["id"]
    sid = call("/login", data={"username": name, "password": password}).json()["token"]
    assert call("/user", token=sid).json()["id"] == uid
    print("PASS signup rollback leaves no partially provisioned account")

    bots = "/user/bots"
    bot = {"username": "bot-" + uuid4().hex[:13], "status": 0}
    with deny_commit(db, "users", "INSERT"):
        call(bots, 500, data=bot, token=sid)
    row = call(bots, 201, data=bot, token=sid).json()
    path = bots + "/" + str(row["id"])
    key = call("/tokens", 201, token=sid, data={
        "title": "Synthetic bot", "owner_id": row["id"], "permissions": {"other": ["user"]},
        "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()["token"]
    assert call("/user", token=key).json()["id"] == row["id"]
    with deny_commit(db, "users", "UPDATE"):
        call(path, 500, token=sid, data={"status": 2}, method="PATCH")
    assert call(path, token=sid).json()["status"] == 0
    call("/user", token=key)
    call(path, token=sid, data={"status": 2}, method="PATCH")
    call("/user", 401, token=key)
    call(path, token=sid, data={"name": "Still inactive"}, method="PATCH")
    call("/user", 401, token=key)
    call(path, token=sid, data={"status": 0}, method="PATCH")
    call("/user", token=key)
    print("PASS bot provisioning, status rollback, rename while inactive and restoration")

    path = "/user/export"
    call(path + "/request", 403, token=sid, data={"password": uuid4().hex})
    assert not call(path, token=sid).json()
    call(path + "/request", token=sid, data={"password": password})
    end = time.monotonic() + 18
    while not call(path, token=sid).json():
        assert time.monotonic() < end, "No export published"
        time.sleep(0.25)
    print("PASS rejected and accepted export requests with owner reauthentication")


def main():
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        check(db, root)


if __name__ == "__main__":
    main()
