"""Private .81 and Rust registration, scope discovery and project-link exchange.

Never print a link path, credentials, request/response bodies or account names.
Only the two disposable servers in this run allow public registration.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import re
import secrets
import subprocess as sp
from tempfile import TemporaryDirectory

import requests

from credential_audit import deny_commit
from read_matrix import NATIVE_SCOPES, RETIRED_NAMES, SPECIFICATION, route_catalog
from record_contention import compete
from restore import compose, created, database, dump, lab, out, restore, verify_lab
from tasks_contention import observe, wait
from traffic_http import candidate, sql

# Independent quota tests use the deployment defaults. This contract makes a
# burst of valid and invalid form submissions on both disposable instances.
OPTIONS = dict(RATELIMIT_NOAUTHLIMIT="90", MAILER_ENABLED="false")


@contextmanager
def baseline(db, files, enabled=True):
    assert db in created
    os.chown(files, 1000, 1000)
    options = dict(OPTIONS, DATABASE_DATABASE=db, FILES_BASEPATH="/private",
                   SERVICE_ENABLEREGISTRATION=str(enabled).lower(),
                   SERVICE_ENABLELINKSHARING=str(enabled).lower(), WEBHOOKS_ENABLED=str(enabled).lower())
    env = [part for key, value in options.items() for part in ("-e", "ASTERING_" + key + "=" + value)]
    instance = out(*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
                   "-v", str(files) + ":/private", *env, "baseline")
    try:
        base = f'http://{lab["address"](instance)}:3456/api'
        lab["wait_for_service"](base)
        yield base
    finally:
        sp.run(["docker", "stop", "-t", "8", instance], check=True, stdout=sp.DEVNULL)


def call(base, path, status=200, *, token=None, data=None, method=None, raw=None, unmounted=False):
    assert base.endswith("/api") and path.startswith("/")
    headers = {"Origin": lab["ORIGIN"]}
    if token:
        headers["Authorization"] = "Bearer " + token
    if raw is not None:
        headers["Content-Type"] = "application/json"
    verb = method or ("GET" if data is None and raw is None else "POST")
    route = "/shares/{share}/auth" if path.startswith("/shares/") else path
    with requests.Session() as session:
        session.trust_env = False
        try:
            reply = session.request(verb, base + "/v2" + path, json=data, data=raw,
                                    headers=headers, allow_redirects=False, timeout=15)
        except requests.RequestException:
            raise AssertionError((route, "local HTTP failure")) from None
    if status is not None:
        assert reply.status_code == status, (route, status, reply.status_code)
    if unmounted:
        # A disabled endpoint is an unmatched route. .81's generic 404 does
        # not have a cache policy. Do not waive it for an unknown active link.
        assert status == 404 and path.startswith("/shares/")
        assert "Set-Cookie" not in reply.headers and b'"token"' not in reply.content
        return {}
    if path == "/register" or path == "/routes" or path.startswith("/shares/"):
        assert "no-store" in reply.headers.get("Cache-Control", "") and not reply.cookies
        assert "Set-Cookie" not in reply.headers
    if reply.status_code == 204:
        return {}
    body = reply.json()
    if reply.status_code >= 400:
        assert "token" not in body and "password" not in body
    return (reply.status_code, body) if status is None else body


def counts(db):
    return sql(db, """SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM projects),
        (SELECT count(*) FROM project_ancestors), (SELECT count(*) FROM project_task_counters),
        (SELECT count(*) FROM saved_filters), (SELECT count(*) FROM project_views),
        (SELECT count(*) FROM buckets), (SELECT count(*) FROM sessions),
        (SELECT count(*) FROM api_tokens), (SELECT count(*) FROM link_shares)""")


def signup():
    name = "entry-" + secrets.token_hex(7)
    return dict(username=name, email=name + "@example.test", language="zh-CN",
                password=secrets.token_hex(18))


def layout(db, uid):
    assert type(uid) is int and uid > 0
    data = sql(db, f"""WITH account AS (
        SELECT id, default_project_id AS pid FROM users WHERE id={uid} AND status=0
        AND NOT coalesce(is_admin,false) AND issuer='local' AND language='zh-CN' AND coalesce(bot_owner_id,0)=0
    ), views AS (
        SELECT v.* FROM project_views v JOIN account u
        ON v.project_id=u.pid OR v.project_id IN (SELECT -id-1 FROM saved_filters WHERE owner_id=u.id)
    ) SELECT
        (SELECT count(*) FROM projects p JOIN account u ON u.id=p.owner_id AND p.id=u.pid AND p.title='Inbox'),
        (SELECT count(*) FROM project_ancestors a JOIN account u ON a.project_id=u.pid
            WHERE ancestor_id=u.pid AND depth=0),
        (SELECT count(*) FROM project_task_counters t JOIN account u ON t.project_id=u.pid WHERE last_index=0),
        (SELECT count(*) FROM saved_filters f JOIN account u ON f.owner_id=u.id),
        (SELECT count(*) FROM views), (SELECT count(*) FROM buckets b JOIN views v ON v.id=b.project_view_id),
        (SELECT count(*) FROM buckets b JOIN views v ON v.id=b.project_view_id WHERE b.id=v.done_bucket_id)""")
    assert data == "1|1|1|1|8|6|2", data


def register(base, db):
    draft = signup()
    credentials = dict(draft, password=draft["password"] + "跃" * 12)
    uid = call(base, "/register", 201, data=credentials)
    assert set(uid) == {"$schema", "created", "updated", "id", "name", "username"}
    assert uid["username"] == draft["username"] and uid["$schema"].endswith("/User.json")
    layout(db, uid["id"])
    other = signup()
    before = counts(db)
    for fields, status, code in [
        ({}, 400, 1004),
        (dict(other, username="bot-reserved"), 400, 1026),
        (dict(other, username="link-share-91872"), 422, 2002),
        (dict(other, username="a b"), 422, 2002),
        (dict(other, email="wrong"), 422, 2002),
        (dict(other, language="wrong"), 422, 2002),
        (dict(other, password=other["password"] + "跃" * 13), 422, 2002),
        (dict(other, username=draft["username"]), 400, 1001),
        (dict(other, email=draft["email"]), 400, 1002),
        (dict(other, username="ab"), 422, None),
        (dict(other, password="short"), 422, None),
        (dict(other, is_admin=True), 422, None),
    ]:
        result = call(base, "/register", status, data=fields)
        assert result.get("code") == code, (status, code, result.get("code"))
    call(base, "/register", 400, raw=b"{")
    assert counts(db) == before
    print("PASS registration, 72-byte boundary, 8 views, 6 buckets and rejected writes")
    return uid["id"], credentials


def sign_in(base, db, account):
    uid, details = account
    token = call(base, "/login", data={k: details[k] for k in ("username", "password")})["token"]
    user = call(base, "/user", token=token)
    assert user["id"] == uid and not user.get("is_admin")
    layout(db, uid)
    return token


def transaction(db, base):
    assert db in created
    sql(db, """CREATE FUNCTION reject_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN RAISE EXCEPTION 'intentional registration rejection'; END;
                $$""")
    before = counts(db)
    draft = signup()
    with deny_commit(db, "users", "INSERT"):
        call(base, "/register", 500, data=draft)
    assert counts(db) == before
    alternate = dict(signup(), email=draft["email"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        a, b = compete(pool, lambda: call(base, "/register", None, data=draft),
                       lambda: call(base, "/register", None, data=alternate))
    created_user, denied = sorted((a, b), key=lambda item: item[0])
    assert created_user[0] == 201 and denied[0] == 400 and denied[1]["code"] == 1002
    layout(db, created_user[1]["id"])
    delta = [int(y) - int(x) for x, y in zip(before.split("|"), counts(db).split("|"), strict=True)]
    assert delta == [1, 1, 1, 1, 1, 8, 6, 0, 0, 0], delta
    print("PASS deferred rollback and concurrent same-email registration, exactly one complete account")


def catalog(base, token):
    result = call(base, "/routes", token=token)
    names = route_catalog(result)
    assert all(set(entry) == {"path", "method"} for group in result.values() for entry in group.values())
    entries = {f"{g}.{a}": route for g, group in result.items() for a, route in group.items()}
    assert entries.keys() == names
    return entries


def normalize(path):
    return re.sub(r":[a-zA-Z0-9_]+|\{[^}]+\}", "{}", path)


def verify_catalog(before, after):
    assert (len(before), len(after)) == (179, 170), (len(before), len(after))
    assert before.keys() - after.keys() == RETIRED_NAMES and after.keys() - before.keys() == NATIVE_SCOPES.keys()
    sdk = {(verb.upper(), normalize("/api/v2" + path))
           for path, methods in SPECIFICATION["paths"].items() for verb in methods}
    for key, target in after.items():
        if key in NATIVE_SCOPES:
            method, path = NATIVE_SCOPES[key]
            assert (target["method"], normalize(target["path"])) == (method, "/api/v2"+path)
            assert (method, "/api/v2"+path) in sdk
            continue
        source = before[key]
        path, method = source["path"], source["method"]
        if key == "feeds.access":
            assert (method, path) == ("GET", "/feeds/*")
            path = "/api/v2/notifications.atom"
        elif key == "mcp.access":
            assert (method, path) == ("POST", "/api/v2/mcp")
            method = "ANY"
        elif path.startswith("/api/v1/") and key != "projects.projectusers":
            path = path.replace("/api/v1/", "/api/v2/", 1)
            if method == "PUT" and key != "projects.backgrounds_upload":
                method = "POST"
            elif method == "POST" and key not in {
                "notifications.mark_all_as_read", "reactions.delete", "teams.members_admin"
            }:
                method = "PATCH" if key == "tasks.update" else "PUT"
        expected = normalize(path)
        if key.startswith("reactions."):
            expected = expected.replace("/api/v2/{}/{}/", "/api/v2/tasks/{}/")
        assert (target["method"], normalize(target["path"])) == (method, expected), key
        if key not in ("projects.projectusers", "mcp.access", "caldav.access"):
            assert (method, normalize(path)) in sdk, key
    print("PASS 179 to 170 permissions, exact 17 retired names and 8 time grants, representative method/path and SDK checks")


def issue(base, token, permissions):
    body = dict(permissions=permissions, title="Synthetic entry",
                expires_at=(datetime.now(timezone.utc) + timedelta(days=1)).isoformat())
    return call(base, "/tokens", 201, token=token, data=body)["token"]


def use_keys(base, tokens, expected):
    assert catalog(base, tokens[0]) == expected
    call(base, "/projects", 401, token=tokens[0])
    call(base, "/routes", 401, token=tokens[1])
    call(base, "/routes", 401)


def exchange(base, share, *, status=200, error=None, body=None, raw=None):
    path = "/shares/" + share["hash"] + "/auth"
    result = call(base, path, status, data=body, raw=raw, method="POST")
    if status != 200:
        assert result.get("code") == error, (status, error, result.get("code"))
        return
    assert set(result) == {"$schema", "id", "hash", "name", "project_id", "permission", "shared_by",
                           "password", "sharing_type", "created", "updated", "token"}
    for key in ("id", "hash", "name", "project_id", "permission", "sharing_type"):
        assert result[key] == share[key], key
    assert not result["password"] and result["shared_by"] is None and result["token"]
    return result["token"]


def make_share(base, owner, project, secret=""):
    result = call(base, project + "/shares", 201, token=owner,
                  data=dict(name="Entry", password=secret, permission=0))
    # .81 only adds the project ID on the exchange response.
    result["project_id"] = int(project.rsplit("/", 1)[1])
    return result


def links(base, owner):
    project = call(base, "/projects", 201, token=owner, data={"title": "Synthetic entry"})["id"]
    path = f"/projects/{project}"
    child = call(base, "/projects", 201, token=owner, data={"title": "Private", "parent_project_id": project})["id"]
    secret = secrets.token_hex(8)
    plain = make_share(base, owner, path)
    protected = make_share(base, owner, path, secret)
    assert plain["sharing_type"] == 1 and protected["sharing_type"] == 2
    exchange(base, {"hash": "fixture"}, status=404, error=3006)
    for payload in (None, {}, {"password": None}):
        exchange(base, protected, status=412, error=13001, body=payload)
    exchange(base, protected, status=403, error=13002, body={"password": "unrelated"})
    for malformed in ({"extra": 1}, {"password": 1}):
        exchange(base, protected, status=422, body=malformed)
    exchange(base, protected, status=400, raw=b"{")
    exchange(base, protected, status=422, raw=b"null")
    token = exchange(base, protected, body={"password": secret, "$schema": "example"})
    print("PASS plain and protected link forms, missing and invalid credentials, no cookies")
    return path, f"/projects/{child}", [(plain, exchange(base, plain), ""), (protected, token, secret)]


def verify_links(base, group, legacy):
    path, child, entries = group
    for share, previous, secret in entries:
        renewed = exchange(base, share, body={"password": secret})
        for token in (previous, renewed):
            guest = call(base, "/user", token=token)
            assert guest["id"] == -share["id"] and not guest.get("is_admin") and not guest.get("email")
            assert call(base, path, token=token)["max_permission"] == 0
            call(base, child, 403, token=token)
            call(base, "/routes", 200 if legacy else 403, token=token)
    print("PASS link exchange in both directions, guest identity, child and catalog boundaries")


def locked_exchange(db, base, owner, project):
    replacement = make_share(base, owner, project, secrets.token_hex(8))
    alternate = replacement["id"]
    assert type(alternate) is int and alternate > 0
    for changing in (True, False):
        secret = secrets.token_hex(8)
        share = make_share(base, owner, project, secret)
        sid = share["id"]
        assert type(sid) is int and sid > 0
        # The writer holds a change in a private transaction. The first
        # lookup sees the committed version. Wait for the final share lock
        # before committing the change. Never copy a digest to the client.
        edit = (f"UPDATE link_shares SET password=(SELECT password FROM link_shares WHERE id={alternate})"
                if changing else "DELETE FROM link_shares")
        with ThreadPoolExecutor(max_workers=1) as pool, observe(db) as tx, observe(db) as watch:
            pid = int(tx(f"BEGIN; {edit} WHERE id={sid} RETURNING pg_backend_pid()"))
            request = pool.submit(exchange, base, share, status=400 if changing else 404,
                                  error=13003 if changing else 3006, body={"password": secret})
            waits = f"""SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
                         AND wait_event_type='Lock' AND {pid}=ANY(pg_blocking_pids(pid)))"""
            wait(lambda: watch(waits) == "t", 6, "exchange did not reach locked recheck")
            assert tx("COMMIT; SELECT 1") == "1"
            request.result(timeout=12)
        exchange(base, share, status=403 if changing else 404, error=13002 if changing else 3006,
                 body={"password": secret})
    print("PASS link exchange rejected concurrent password replacement and revocation")


def exercise(base, db, legacy):
    print("Writing", ".81" if legacy else "Rust")
    account = register(base, db)
    owner = sign_in(base, db, account)
    listing = catalog(base, owner)
    keys = (issue(base, owner, {"other": ["routes"]}), issue(base, owner, {"tasks": ["read_all"]}))
    use_keys(base, keys, listing)
    group = links(base, owner)
    verify_links(base, group, legacy)
    if not legacy:
        locked_exchange(db, base, owner, group[0])
    return account, listing, keys, group


def reread(base, db, sample, legacy):
    account, _, keys, group = sample
    owner = sign_in(base, db, account)
    listing = catalog(base, owner)
    use_keys(base, keys, listing)
    verify_links(base, group, legacy)
    print("PASS cross-version login, scope-limited API keys and guest tokens")
    return listing


def disabled(base, db, sample):
    account, scopes, _, group = sample
    owner = sign_in(base, db, account)
    before = counts(db)
    call(base, "/register", 404, data=signup())
    share, token, _ = group[2][0]
    call(base, "/shares/" + share["hash"] + "/auth", 404, method="POST", unmounted=True)
    call(base, group[0], 401, token=token)
    reduced = catalog(base, owner)
    removed = {key for key in scopes if key.split(".")[0] in ("projects_shares", "projects_webhooks", "webhooks")}
    assert len(removed) == 9
    assert reduced == {k: v for k, v in scopes.items() if k not in removed}
    assert counts(db) == before
    print("PASS closed registration, unavailable link exchange and disabled feature catalog")


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        target = root / "restricted" / "audit.log"
        with baseline(db, files) as base:
            first = exercise(base, db, True)
        with candidate(db, files, SERVICE_ENABLEREGISTRATION="true", AUDIT_ENABLED="false",
                       AUDIT_LOGFILE=str(target), **OPTIONS) as host:
            base = host + "/api"
            listing = reread(base, db, first, False)
            verify_catalog(first[1], listing)
            second = exercise(base, db, False)
            assert second[1] == listing
            transaction(db, base)
        assert not target.parent.exists()
        print("PASS no activity records by default with a configured destination and recording off")
        with baseline(db, files) as base:
            assert reread(base, db, second, True) == first[1]
        with baseline(db, files, enabled=False) as base:
            disabled(base, db, first)
        with candidate(db, files, SERVICE_ENABLELINKSHARING="false", WEBHOOKS_ENABLED="false", **OPTIONS) as host:
            disabled(host + "/api", db, second)
        print("PASS SDK-219, SDK-220, SDK-221")


if __name__ == "__main__":
    main()
