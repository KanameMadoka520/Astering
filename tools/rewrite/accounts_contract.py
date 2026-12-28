"""Operator, account journal and usage checks. Only run through tools/rewrite/lab."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from unittest.mock import patch
from uuid import uuid4

import restore
from handshake_contract import form, grant
from identity_contract import LIMITS, login, user
from record_contention import compete
from recovery_contract import request
from retirement_contract import CANCEL
from traffic_http import candidate, sql

ACCOUNTS = "/system/accounts"
EVENTS = ACCOUNTS + "/events"
ACCESS = ACCOUNTS + "/access"
USAGE = "/system/usage/users"
VIEW = "/system/usage/access"
PRIVATE = "private-" + uuid4().hex
MESSAGE = "synthetic note " + uuid4().hex
COLUMNS = {"id", "actor_id", "actor_username", "target_id", "target_username", "action", "old_status",
           "new_status", "revoked_sessions", "revoked_api_tokens", "reason", "created"}
CONTROL = {"is_superadmin", "is_protected", "protected_reason", "can_change_status", "can_revoke_access",
           "sessions", "api_tokens", "bots"}


@dataclass(repr=False)
class Person:
    uid: int
    credentials: dict
    token: str

    @property
    def name(self):
        return self.credentials["username"]

    @property
    def password(self):
        return self.credentials["password"]

    @property
    def status(self):
        return f"{ACCOUNTS}/{self.uid}/status"

    @property
    def revoke(self):
        return f"{ACCOUNTS}/{self.uid}/revoke-access"

    @property
    def confirm(self):
        return {"confirm_username": self.name}

    def change(self, before=0, after=2):
        return dict(self.confirm, expected_status=before, status=after)


def person(host, uid=None):
    if uid:
        details = dict(username="mapper", password=os.environ["LAB_LOGIN"])
    else:
        uid, details = user(host)
    token, _ = login(host, details)
    return Person(uid, details, token)


@dataclass(repr=False)
class Site:
    host: str
    admin: Person
    viewer: Person
    legacy: bool = False

    def send(self, path, body=None, code=200, *, bearer=None):
        if bearer is None:
            bearer = self.viewer.token if path.startswith("/system/usage/") else self.admin.token
        r = request(self.host, path, body, bearer, method="GET" if body is None else "POST", code=code)
        assert "no-store" in r.headers.get("Cache-Control", ""), (path, r.status_code)
        assert all(value not in r.text for value in (PRIVATE, "@example.test", self.admin.token,
                   self.viewer.token, self.admin.password, self.viewer.password))
        return r

    def __call__(self, *args, **kwargs):
        r = self.send(*args, **kwargs)
        return r.json() if r.content and r.status_code < 400 else {}

    def row(self, person, path=ACCOUNTS):
        data = self(path + "?q=" + person.name)
        assert data["total"] == 1
        row, = data["items"]
        assert row["id"] == person.uid
        return row

    def events(self, target):
        return self(f"{EVENTS}?target_id={target.uid}")["items"]


@contextmanager
def roles(db, files, admin, viewer):
    # Keep restore's disposable-database and sole mapper-operator checks.
    # Supply a separate usage-only account to these two temporary services.
    checked = restore.mapper_operator
    assert db in restore.created and viewer.uid != admin.uid
    assert sql(db, f"SELECT username FROM users WHERE id={viewer.uid}") == viewer.name

    def operator(name, uid):
        assert (name, uid) == (db, admin.uid)
        return checked(name, uid) | {"ASTERING_USAGE_ADMIN_IDS": str(viewer.uid)}

    with patch.object(restore, "mapper_operator", operator):
        with restore.old(db, files, operator=admin.uid) as go, restore.new(db, files, operator=admin.uid) as rust:
            yield Site(go, admin, viewer, True), Site(rust, admin, viewer)


def token(host, owner, bot=None):
    grant_to = bot.uid if bot else owner.uid
    expires = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    spec = dict(title="sample", owner_id=grant_to, permissions={"projects": ["read_one"]}, expires_at=expires)
    return request(host, "/tokens", spec, owner.token, code=201).json()["token"]


def project(host, member, viewer):
    project_id = request(host, "/projects", dict(title=PRIVATE), member.token, code=201).json()["id"]
    path = "/projects/" + str(project_id)
    request(host, path + "/users", dict(username=viewer.name, permission=1), member.token, code=201)
    request(host, path + "/tasks", dict(title=PRIVATE), viewer.token, code=201)
    share = request(host, path + "/shares", dict(name="temporary", permission=1), member.token, code=201).json()
    guest = request(host, "/shares/" + share["hash"] + "/auth", {}).json()["token"]
    return path, guest


def journal(db):
    return sql(db, "SELECT row_to_json(j) FROM account_admin_events j ORDER BY id")


def counts(db, target):
    row = sql(db, f"""WITH owners AS (SELECT id FROM users WHERE id={target.uid} OR bot_owner_id={target.uid})
        SELECT (SELECT status FROM users WHERE id={target.uid}),
               (SELECT count(*) FROM sessions WHERE user_id IN (SELECT id FROM owners)),
               (SELECT count(*) FROM api_tokens WHERE owner_id IN (SELECT id FROM owners)),
               (SELECT count(*) FROM oauth_codes WHERE user_id IN (SELECT id FROM owners))""")
    return tuple(map(int, row.split("|")))


def roles_and_separation(db, site, member, guest, admin_key, instance):
    admin, viewer = site.admin, site.viewer
    before = journal(db), counts(db, member)
    assert site(ACCESS)["current_user_id"] == admin.uid and site(ACCESS)["can_manage_accounts"]
    assert site(VIEW)["can_view_usage"]
    assert not site(VIEW, bearer=admin.token)["can_view_usage"]
    site(USAGE, code=403, bearer=admin.token)
    for ordinary in (viewer, member, instance):
        grant = site(ACCESS, bearer=ordinary.token)
        assert grant["current_user_id"] == ordinary.uid and not grant["can_manage_accounts"]
        for url, body in [(ACCOUNTS, None), (EVENTS, None), (member.status, member.change()),
                          (member.revoke, member.confirm)]:
            site(url, body, 403, bearer=ordinary.token)
        if ordinary is not viewer:
            assert not site(VIEW, bearer=ordinary.token)["can_view_usage"]
            site(USAGE, code=403, bearer=ordinary.token)
    for bearer, expected in [("", 401), (admin_key, 401), (guest, 403 if site.legacy else 401)]:
        for url, body in [(ACCOUNTS, None), (ACCESS, None), (EVENTS, None), (member.status, member.change()),
                          (member.revoke, member.confirm), (VIEW, None), (USAGE, None)]:
            site(url, body, expected, bearer=bearer)
    assert (journal(db), counts(db, member)) == before


def invalid_inputs(db, site, member):
    before = journal(db), counts(db, member)
    for route in [ACCOUNTS, EVENTS, USAGE]:
        initial = site(route)
        assert initial["per_page"] == 25
        for empty in ["?page=", "?per_page=", "?page=&per_page="]:
            assert site(route + empty)["per_page"] == 25
        for suffix in ["?page=0", "?page=-1", "?per_page=0", "?per_page=bad"]:
            site(route + suffix, code=422)
        if route == EVENTS:
            for suffix in ["?page=10000001", "?per_page=101", "?target_id=-1", "?target_id=bad"]:
                site(route + suffix, code=422)
        else:
            assert site(route + "?per_page=101")["per_page"] == 50
            assert not site(route + "?page=10000001")["items"]
            for suffix in ["?sort_by=email", "?order_by=DESC", "?status=other", "?anomaly=some",
                           "?role=owner", "?q=" + "a" * 251, "?q=" + "%20" * 251]:
                site(route + suffix, code=422)
    for path, body in [(member.status, member.change()), (member.revoke, member.confirm)]:
        for extra in [dict(confirm_username=""), dict(confirm_username="a" * 251), dict(reason="字" * 251),
                      dict(owner_id=member.uid), dict(reason=False)]:
            site(path, body | extra, 422)
        site(path, dict(body, confirm_username=member.name.upper()), 409)
        site(path, dict(body, confirm_username=" " + member.name), 409)
        for key in ["0", "-1", "bad"]:
            site(path.replace(f"/{member.uid}/", f"/{key}/"), body, 422)
        site(path.replace(f"/{member.uid}/", "/99999999/"), body, 404)
    for field in member.change():
        trimmed = {k: v for k, v in member.change().items() if k != field}
        site(member.status, trimmed, 422)
        site(member.status, trimmed | {field: None}, 422)
    for extra in [dict(status=1), dict(status=3), dict(status="0"), dict(expected_status=-1),
                  dict(expected_status=4)]:
        site(member.status, member.change() | extra, 422)
    site(member.status, member.change(0, 0), 409)
    site(member.status, member.change(2, 0), 409)
    assert (journal(db), counts(db, member)) == before


def catalog(go, rust, member, bot):
    filters = ["?status=" + k for k in ("active", "disabled", "email_confirmation_required", "account_locked")]
    filters += ["?role=" + k for k in ("human", "bot", "usage_admin", "instance_admin")]
    filters += ["?sort_by=" + k + "&order_by=desc" for k in
                ("id", "username", "projects_owned", "projects_created_24h", "projects_created_7d",
                 "tasks_owned", "tasks_created", "file_bytes", "ai_bytes")]
    filters += ["?q=" + member.name.upper(), "?q=example.test", "?anomaly=flagged", "?page=2&per_page=3"]
    for path in (ACCOUNTS, USAGE):
        old = go(path)
        new = rust(path)
        for snapshot in (old, new):
            assert all(not {"email", "password", "token", "session_id"} & set(x) for x in snapshot["items"])
            assert snapshot["overview"]["users"] == snapshot["total"]
            assert snapshot["as_of"] == snapshot["overview"]["as_of"]
            for row in snapshot["items"]:
                if path == USAGE:
                    assert CONTROL.isdisjoint(row)
                else:
                    assert CONTROL.issubset(row)
        assert [x.split(":")[0] for x in old["definitions"]] == [x.split(":")[0] for x in new["definitions"]]
        for snapshot in (old, new):
            snapshot["overview"].pop("as_of")
        assert old["overview"] == new["overview"]
        assert old["items"] == new["items"]
        for query in filters:
            left, right = [site(path + query) for site in (go, rust)]
            assert left["total"] == right["total"] and left["items"] == right["items"], (path, query[:25])
            if "example.test" in query:
                assert not right["total"]
        for site in (go, rust):
            owner = site.row(member, path)
            assert owner["ai_bytes"] == 21 and owner["ai_conversations"] == 1
            assert owner["tasks_owned"] >= 1 and owner["projects_owned"] >= 1
            assert site.row(site.viewer, path)["tasks_created"] >= 1
            assert site.row(bot, path)["is_bot"]
            assert site(path + "?role=usage_admin")["total"] == 1
            report = site(path + "?q=" + member.name)
            assert report["overview"]["users"] == new["total"] and report["total"] == 1


def protected(db, go, rust, bot, instance, pending, locked, deleting):
    for site in (go, rust):
        for target, reason, may_revoke in [(site.admin, "self", False), (bot, "bot", False),
                                         (instance, "instance_admin", True), (pending, "verification_required", True),
                                         (locked, "locked", True), (deleting, "deletion_scheduled", False)]:
            row = site.row(target)
            assert row["protected_reason"] == reason
            assert not row["can_change_status"] and row["can_revoke_access"] == may_revoke
            assert row["is_protected"] != may_revoke
            before = journal(db), counts(db, target)
            site(target.status, target.change(row["status"], 0 if row["status"] else 2), 403)
            if not may_revoke:
                site(target.revoke, target.confirm, 403)
            assert (journal(db), counts(db, target)) == before
            if may_revoke:
                reply = site(target.revoke, dict(target.confirm, reason=None, **{"$schema": "urn:test"}))
                assert reply["status"] == row["status"] and reply["revoked_sessions"] == before[1][1]
                assert counts(db, target) == (row["status"], 0, 0, 0)
                assert site.events(target)[0]["action"] == "access_revoked"
    assert go.events(instance) == rust.events(instance)


def withdrawal(db, go, rust, member):
    admin, viewer = go.admin, go.viewer
    before = journal(db)
    for service in (go, rust):
        for subject in (admin, viewer):
            access, allowed = ((ACCESS, "can_manage_accounts") if subject is admin else (VIEW, "can_view_usage"))
            sql(db, f"UPDATE users SET deletion_scheduled_at='0001-01-01' WHERE id={subject.uid}")
            assert go(access)[allowed] and rust(access)[allowed]
            sql(db, f"UPDATE users SET deletion_scheduled_at=now()+interval '3 days' WHERE id={subject.uid}")
            assert not rust(access)[allowed]
            if subject is admin:
                go(ACCESS, code=403)
                for site in (go, rust):
                    site(ACCOUNTS, code=403)
                    site(EVENTS, code=403)
                    site(member.revoke, member.confirm, 403)
                    site(member.status, member.change(), 403)
            else:
                assert go(VIEW)[allowed]
                go(USAGE)
                rust(USAGE, code=403)
            request(service.host, CANCEL, dict(password=subject.password), subject.token, code=204)
            assert sql(db, f"SELECT deletion_scheduled_at IS NULL FROM users WHERE id={subject.uid}") == "t"
            for site in (go, rust):
                assert site(access)[allowed]
                site(ACCOUNTS if subject is admin else USAGE)
    assert journal(db) == before


def seed_stale(db, member, bot):
    # Simulate credentials retained by earlier non-HTTP suspension paths.
    for target in (member, bot):
        sql(db, f"""INSERT INTO sessions(id,user_id,token_hash,last_active,created)
                    VALUES(gen_random_uuid()::text,{target.uid},gen_random_uuid()::text,now(),now());
            INSERT INTO api_tokens(owner_id,title,permissions,created,expires_at)
                    VALUES({target.uid},'legacy','{{}}',now(),now()+interval '1 hour');
            INSERT INTO oauth_codes(user_id,code,expires_at,client_id,redirect_uri,code_challenge,code_challenge_method,created)
                    VALUES({target.uid},gen_random_uuid()::text,now()+interval '1 hour','fixture','','','',now())""")


def receipt(site, observer, member, action, result, old, new, sessions, tokens, reason):
    assert result["user_id"] == member.uid and result["status"] == new
    assert (result["revoked_sessions"], result["revoked_api_tokens"]) == (sessions, tokens)
    event = site.events(member)[0]
    assert event == observer.events(member)[0]
    assert set(event) == COLUMNS and event["id"] == result["event_id"] and event["action"] == action
    assert event["actor_id"] == site.admin.uid and event["actor_username"] == site.admin.name
    assert event["target_id"] == member.uid and event["target_username"] == member.name
    assert (event["old_status"], event["new_status"]) == (old, new) and event["reason"] == reason
    assert event["revoked_sessions"] == sessions and event["revoked_api_tokens"] == tokens


def ensure_resources(site, path, guest, viewer, admin):
    for actor, status in [(guest, 200), (viewer.token, 200), (admin.token, 403)]:
        request(site.host, path, token=actor, method="GET", code=status)


def revoke(db, writer, peer, member, bot, path, guest, stale):
    who, cookie = login(writer.host, member.credentials)
    auth = Person(member.uid, member.credentials, who)
    api, machine = token(writer.host, auth), token(writer.host, auth, bot)
    pending = grant(writer.host, 2, who)
    for site in (writer, peer):
        request(site.host, "/user", token=who, method="GET")
        request(site.host, path, token=api, method="GET")
        request(site.host, path, token=machine, method="GET", code=403)
        ensure_resources(site, path, guest, site.viewer, site.admin)
    seed_stale(db, member, bot)
    status, sessions, keys, codes = counts(db, member)
    assert status == 0 and sessions >= 3 and keys == 4 and codes == 3
    for site in (writer, peer):
        row = site.row(member)
        assert row["bots"] == 1 and row["sessions"] == sessions and row["api_tokens"] == keys
    before = counts(db, writer.viewer)
    response = writer(member.revoke, dict(member.confirm, reason="  " + MESSAGE + "  "))
    assert counts(db, member) == (0, 0, 0, 0) and counts(db, writer.viewer) == before
    receipt(writer, peer, member, "access_revoked", response, 0, 0, sessions, keys, MESSAGE)
    for site in (writer, peer):
        request(site.host, "/user/token/refresh", {}, cookie=cookie, code=401)
        form(site.host, 2, pending, status=400)
        for credential in (api, machine):
            request(site.host, path, token=credential, method="GET", code=401)
        response = request(site.host, "/user", token=who, method="GET", code=None)
        if site.legacy and not writer.legacy and response.status_code == 200:
            assert response.json()["id"] == member.uid
            stale.append((site.host, who, time.monotonic() + 31))
        else:
            assert response.status_code == 401
        ensure_resources(site, path, guest, site.viewer, site.admin)


def transitions(db, writer, peer, member, bot):
    # Warm both filters before the peer edits the account.
    for site in (writer, peer):
        site(ACCOUNTS + "?status=active")
        site(USAGE + "?status=active")
    who, cookie = login(peer.host, member.credentials)
    pending = grant(peer.host, 2, who)
    seed_stale(db, member, bot)
    status, sessions, keys, codes = counts(db, member)
    assert status == 0 and codes == 3 and sessions >= 3
    reply = writer(member.status, dict(member.change(), reason="界" * 250, **{"$schema": "urn:test"}))
    receipt(writer, peer, member, "status_changed", reply, 0, 2, sessions, keys, "界" * 250)
    assert counts(db, member) == (2, 0, 0, 0)
    for site in (writer, peer):
        assert site.row(member)["status"] == 2
        if not site.legacy or site is writer:
            for path in (ACCOUNTS, USAGE):
                found = site(path + "?status=disabled&q=" + member.name)
                assert found["total"] == 1 and found["items"][0]["status"] == 2
                assert not site(path + "?status=active&q=" + member.name)["total"]
        assert request(site.host, "/login", member.credentials, code=412).json()["code"] == 1020
        request(site.host, "/user/token/refresh", {}, cookie=cookie, code=401)
        form(site.host, 2, pending, status=400)
    seed_stale(db, member, bot)
    assert counts(db, member) == (2, 2, 2, 2)
    peer(member.status, member.change(), 409)
    activated = peer(member.status, dict(member.change(2, 0), reason=None))
    receipt(peer, writer, member, "status_changed", activated, 2, 0, 2, 2, "")
    assert counts(db, member) == (0, 0, 0, 0)
    for site in (writer, peer):
        request(site.host, "/user/token/refresh", {}, cookie=cookie, code=401)
        form(site.host, 2, pending, status=400)
    fresh, _ = login(writer.host, member.credentials)
    assert fresh != who
    request(peer.host, "/user", token=fresh, method="GET")


def rollback(db, writer, peer, member, bot):
    who, cookie = login(peer.host, member.credentials)
    pending = grant(peer.host, 2, who)
    seed_stale(db, member, bot)
    before = journal(db), counts(db, member)
    sql(db, """CREATE FUNCTION abort_audit() RETURNS trigger AS $$
            BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$ LANGUAGE plpgsql;
        CREATE CONSTRAINT TRIGGER fail_commit AFTER INSERT ON account_admin_events
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION abort_audit()""")
    try:
        for path, body in [(member.status, member.change()), (member.revoke, member.confirm)]:
            writer(path, body, 503)
            assert (journal(db), counts(db, member)) == before
    finally:
        sql(db, "DROP TRIGGER fail_commit ON account_admin_events; DROP FUNCTION abort_audit()")
    request(writer.host, "/user", token=who, method="GET")
    request(writer.host, "/user/token/refresh", {}, cookie=cookie)
    assert form(writer.host, 2, pending)["access_token"]
    peer(member.revoke, member.confirm)
    assert counts(db, member) == (0, 0, 0, 0)


def contention(db, first, second, member, bot):
    with ThreadPoolExecutor(max_workers=2) as pool:
        for _ in range(3):
            before = len(first.events(member))
            seed_stale(db, member, bot)
            a, b = compete(pool, lambda: first.send(member.status, member.change(), None),
                           lambda: second.send(member.status, member.change(), None))
            assert sorted([a.status_code, b.status_code]) == [200, 409]
            assert counts(db, member) == (2, 0, 0, 0)
            events = second.events(member)
            assert len(events) == before + 1 and events[0]["revoked_sessions"] == 2
            first(member.status, member.change(2, 0))
            seed_stale(db, member, bot)
            a, b = compete(pool, lambda: first(member.revoke, member.confirm),
                           lambda: second(member.revoke, member.confirm))
            assert sorted([a["revoked_sessions"], b["revoked_sessions"]]) == [0, 2]
            assert sorted([a["revoked_api_tokens"], b["revoked_api_tokens"]]) == [0, 2]
            assert a["event_id"] != b["event_id"] and counts(db, member) == (0, 0, 0, 0)
    assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"


def suspend_reader(db, go, rust, viewer):
    # Warm the old process before Rust suspends and reactivates a usage-only
    # reader. Record any .81 SID-cache hit, then require a clean restart to
    # reject it. Neither a disabled identity nor Rust may serve stale data.
    prior = viewer.token
    for site in (go, rust):
        assert site(VIEW)["can_view_usage"] and site(USAGE)["items"]
    result = rust(viewer.status, viewer.change())
    assert result["revoked_sessions"] >= 1 and counts(db, viewer) == (2, 0, 0, 0)
    for url in (VIEW, USAGE):
        rust(url, code=401)
        refused = go.send(url, code=None)
        assert refused.status_code in (401, 403, 412)
        assert "items" not in refused.json()
    assert not rust.row(viewer)["is_usage_admin"]
    assert not rust(ACCOUNTS + "?role=usage_admin")["total"]
    rust(viewer.status, viewer.change(2, 0))
    for url in (VIEW, USAGE):
        rust(url, code=401)
    resumed = go.send(USAGE, code=None)
    assert resumed.status_code in (200, 401)
    print("OBSERVED .81 prewarmed usage session after peer reactivation", resumed.status_code)
    viewer.token, _ = login(rust.host, viewer.credentials)
    assert viewer.token != prior
    for site in (go, rust):
        assert site(VIEW)["can_view_usage"] and site(USAGE)["items"]
        site(EVENTS, code=403, bearer=viewer.token)
    return prior


def history(db, go, rust, member, unused):
    rust(unused.revoke, dict(unused.confirm, reason="history"))
    event = go.events(unused)[0]
    assert event == rust.events(unused)[0]
    # Simulate the end of the account-retention window on a synthetic spare identity.
    assert unused.name.startswith("check-")
    sql(db, f"DELETE FROM users WHERE id={unused.uid}")
    for site in (go, rust):
        assert site.events(unused) == [event]
        site(unused.revoke, unused.confirm, 404)
        all_events = site(EVENTS + "?per_page=50")
        assert all_events["total"] == len(all_events["items"])
        assert all_events["items"][0] == event
        scoped = site.events(member)
        assert all(x["target_id"] == member.uid and set(x) == COLUMNS for x in scoped)
        assert [x["id"] for x in scoped] == sorted({x["id"] for x in scoped}, reverse=True)
        for page in [1, 2, 3]:
            subset = site(f"{EVENTS}?target_id={member.uid}&per_page=3&page={page}")
            assert subset["total"] == len(scoped) and subset["items"] == scoped[3 * page - 3:3 * page]
    assert go(EVENTS + "?per_page=50")["items"] == rust(EVENTS + "?per_page=50")["items"]


def setup(db, files):
    operator = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    # Create synthetic identities on a standalone registration service.
    # Both operator services use their normal authentication budgets.
    with candidate(db, files, SERVICE_ENABLEREGISTRATION="true", **LIMITS) as root:
        host = root + "/api"
        admin = person(host, operator)
        viewer, member, instance, pending, locked, deleting, unused = [person(host) for _ in range(7)]
        path, guest = project(host, member, viewer)
        botname = "bot-" + uuid4().hex[:12]
        child = request(host, "/user/bots", dict(username=botname), member.token, code=201).json()
        bot = Person(child["id"], dict(username=botname), "")
        admin_key = token(host, admin)
        sql(db, f"""UPDATE users SET is_admin=true WHERE id={instance.uid};
            UPDATE users SET status=1 WHERE id={pending.uid};
            UPDATE users SET status=3 WHERE id={locked.uid};
            UPDATE users SET deletion_scheduled_at=now()+interval '3 days' WHERE id={deleting.uid}""")
        assert not request(host, ACCESS, token=admin.token, method="GET").json()["can_manage_accounts"]
        assert not request(host, VIEW, token=viewer.token, method="GET").json()["can_view_usage"]
    ai = files / ".tcymc-ai"
    folder = ai / "conversations" / str(member.uid)
    (folder / "attachments").mkdir(parents=True, exist_ok=True)
    (ai / f"{member.uid}.enc").write_bytes(b"abcd")
    (folder / ".mcp-settings").write_bytes(b"xy")
    (folder / ".automations.enc").write_bytes(b"xyz")
    (folder / (str(uuid4()) + ".enc")).write_bytes(b"12345")
    (folder / "unrelated.enc").write_bytes(PRIVATE.encode())
    (folder / "attachments" / ("ab" * 32 + ".enc")).write_bytes(b"1234567")
    return admin, viewer, member, bot, instance, pending, locked, deleting, unused, path, guest, admin_key


def main():
    if not __debug__:
        raise RuntimeError("Enable assertions")
    os.umask(0o077)
    restore.verify_lab()
    with restore.database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "base", root / "files"
        restore.restore(db, pg, restore.dump("reference", pg))
        pg.unlink()
        files.mkdir()
        (admin, viewer, member, bot, instance, pending, locked, deleting, unused,
         path, guest, key) = setup(db, files)
        with roles(db, files, admin, viewer) as (go, rust):
            for site in (go, rust):
                roles_and_separation(db, site, member, guest, key, instance)
            print("PASS 229-233 238-239 independent grants, guest, operator API key and instance-admin denial")
            for site in (go, rust):
                invalid_inputs(db, site, member)
            print("PASS operation guards, input types, journal limits, paging and no writes on refusal")
            catalog(go, rust, member, bot)
            print("PASS operator vs usage-only metadata, attribution, encrypted lengths, filters and totals")
            protected(db, go, rust, bot, instance, pending, locked, deleting)
            print("PASS self, bot, verification, security lock, instance administrator and pending deletion")
            withdrawal(db, go, rust, member)
            print("PASS legacy zero dates, deletion countdown, two generations of withdrawal and recovery")
            stale = []
            for writer, peer in [(rust, go), (go, rust)]:
                revoke(db, writer, peer, member, bot, path, guest, stale)
            print("PASS human and bot sessions, scoped keys, OAuth grants, project and public link retention")
            for writer, peer in [(rust, go), (go, rust)]:
                transitions(db, writer, peer, member, bot)
            print("PASS both directions of suspension and activation, cached filters and stale credentials")
            for writer, peer in [(rust, go), (go, rust)]:
                rollback(db, writer, peer, member, bot)
            print("PASS deferred audit commit failure preserves identity, refresh and OAuth grants")
            contention(db, go, rust, member, bot)
            print("PASS six mixed-process races, one CAS winner and exact revoked counts, no deadlocks")
            former = suspend_reader(db, go, rust, viewer)
            print("PASS usage-reader suspension, live identity checks, reinstatement and fresh login")
            history(db, go, rust, member, unused)
            print("PASS immutable journal, paging, target filter and retained historical names after removal")
            for host, prior, until in stale:
                time.sleep(max(0, until - time.monotonic()))
                request(host, "/user", token=prior, method="GET", code=401)
            print("PASS previously warmed .81 sessions rechecked after expiry", len(stale))
        with restore.old(db, files, operator=admin.uid) as fallback:
            check = Site(fallback, admin, viewer, True)
            assert check.events(member) and check.row(member)["status"] == 0
            assert not check(VIEW)["can_view_usage"]
            check(USAGE, code=401, bearer=former)
            check(USAGE, code=403)
        with restore.new(db, files) as restart:
            check = Site(restart, admin, viewer)
            assert not check(ACCESS)["can_manage_accounts"] and not check(VIEW)["can_view_usage"]
            check(ACCOUNTS, code=403)
            check(EVENTS, code=403)
            check(member.revoke, member.confirm, 403)
        print("PASS downgrade with journal and live grant removal after restart")


if __name__ == "__main__":
    main()
