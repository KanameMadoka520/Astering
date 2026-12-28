"""Native site management, invitations and role boundaries on a disposable .81 restore."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import requests

from archive_http import cli
from cli_http import local_relay
from credential_audit import deny_commit, verify_journal
from entry_contract import call, exchange, issue, make_share, signup
from restore import database, dump, lab, restore, verify_lab
from traffic_http import candidate, sql

USERS, PROJECTS, INVITES = "/admin/users", "/admin/projects", "/admin/invite-links"
CHECK = "/invite-links/check"
STANDARD = ["administration", "invitations", "time_tracking"]
SENTINEL = "private-" + uuid4().hex


class Panel:
    def __init__(self, base, bearer=None):
        self.base, self.bearer = base, bearer

    def request(self, path, status=200, *, data=None, method=None, params=None):
        verb = method or ("GET" if data is None else "POST")
        headers = {"Origin": lab["ORIGIN"]}
        if self.bearer:
            headers["Authorization"] = "Bearer " + self.bearer
        if verb == "PATCH":
            headers["Content-Type"] = "application/merge-patch+json"
        with requests.Session() as session:
            session.trust_env = False
            reply = session.request(verb, self.base + "/v2" + path, json=data, headers=headers,
                                    params=params, timeout=16, allow_redirects=False)
        if status is not None:
            assert reply.status_code == status, (verb, path, status, reply.status_code)
        assert "no-store" in reply.headers.get("Cache-Control", ""), (path, "missing cache policy")
        if reply.status_code >= 400:
            assert SENTINEL not in reply.text and '"password"' not in reply.text and '"token"' not in reply.text
        if path.startswith("/admin/"):
            assert not reply.cookies and SENTINEL not in reply.text
        return reply

    def __call__(self, path, status=200, **args):
        reply = self.request(path, status, **args)
        return reply.json() if reply.content else {}

    def patch(self, path, code=200, **body):
        return self(path, code, data=body, method="PATCH")


def login(base, person):
    return Panel(base, call(base, "/login", data={k: person[k] for k in ("username", "password")})["token"])


def provision(db, files):
    people = [signup() for _ in range(5)]
    with candidate(db, files, SERVICE_ENABLEREGISTRATION="true") as host:
        base = host + "/api"
        assert call(base, "/info")["astering_modules"] == STANDARD
        for person in people:
            person["id"] = call(base, "/register", 201, data=person)["id"]
        call(base, "/register", 422, data=dict(signup(), is_admin=True))
    cli(db, files, "user", "set-admin", people[0]["username"], "--admin")
    assert sql(db, f"SELECT is_admin FROM users WHERE id={people[0]['id']}") == "t"
    cli(db, files, "user", "set-admin", people[0]["username"], "--no-admin", fail=True)
    return people


def negative(app, user, project, status):
    for method, path in [
        ("GET", "/admin/overview"), ("GET", "/admin/teams"), ("GET", PROJECTS),
        ("PATCH", f"{PROJECTS}/{project}/owner"), ("GET", USERS), ("POST", USERS),
        ("PATCH", f"{USERS}/{user}/admin"), ("PATCH", f"{USERS}/{user}/password"),
        ("POST", f"{USERS}/{user}/password-reset-email"), ("PATCH", f"{USERS}/{user}/status"),
        ("DELETE", f"{USERS}/{user}"), ("GET", INVITES), ("POST", INVITES),
        ("DELETE", INVITES + "/1")
    ]:
        app.request(path, status, method=method, data={} if method in ("PATCH", "POST") else None)


def roles(db, base, people, queue):
    principal, member, maintenance, usage, settings = people
    admin, other = login(base, principal), login(base, member)
    assert call(base, "/user", token=admin.bearer)["is_admin"]
    stats = admin("/admin/overview")
    assert stats["astering_modules"] == STANDARD + ["activity_log"]
    assert stats["users"] == int(sql(db, "SELECT count(*) FROM users"))
    assert not call(base, "/info")["auth"]["local"]["registration_enabled"]
    call(base, "/register", 404, data=signup())
    project = admin("/projects", 201, data={"title": "Session boundary"})["id"]
    key = issue(base, admin.bearer, {"other": ["routes"]})
    guest = exchange(base, make_share(base, admin.bearer, f"/projects/{project}"))
    for actor, status in [(Panel(base), 401), (Panel(base, key), 401), (Panel(base, guest), 401),
                          (other, 404), (login(base, maintenance), 404)]:
        negative(actor, member["id"], project, status)
    print("PASS 14 endpoints reject anonymous, key, guest, ordinary and operator sessions before body parsing")
    for person in people:
        uid = person["id"]
        rows = admin(USERS, params={"q": person["username"], "per_page": 2})
        assert rows["total"] == 1
        row, = rows["items"]
        assert row["id"] == uid and row["is_admin"] is (person == principal)
        assert not row.keys() & {"password", "token", "settings", "sessions", "totp_secret"}
        assert row["is_protected"] is (person in people[2:])
        if person == member:
            continue
        path = f"{USERS}/{uid}"
        admin.patch(path + "/admin", 403, is_admin=False)
        admin.patch(path + "/password", 403, new_password=uuid4().hex)
        admin.patch(path + "/status", 403, status=2)
        admin(path + "/password-reset-email", 403, data={})
        for mode in ("scheduled", "now"):
            admin(path, 403, method="DELETE", params={"mode": mode})
    assert queue.empty()
    print("PASS protected roles, self service, independent usage/settings/operations grants and minimal projections")
    site = dict(signup(), email="guest@example.test")
    form = dict(site, name="Test member", skip_email_confirm=True)
    record = admin(USERS, 201, data=form)
    uid = record["id"]
    assert not record["is_admin"] and record["status"] == 0 and record["name"] == form["name"]
    assert sql(db, f"SELECT default_project_id>0 FROM users WHERE id={uid}") == "t"
    assert 400 <= admin.request(USERS, None, data=form).status_code < 500
    path = f"{USERS}/{uid}"
    account = login(base, site)
    account("/admin/overview", 404)
    assert admin.patch(path + "/admin", is_admin=True)["is_admin"]
    account("/admin/overview")
    assert not admin.patch(path + "/admin", is_admin=False)["is_admin"]
    account("/admin/overview", 404)
    admin.patch(path + "/status", 422, status=7)
    assert admin.patch(path + "/status", status=2)["status"] == 2
    account("/user", 401)
    assert admin.patch(path + "/status", status=0)["status"] == 0
    account("/user", 401)
    account = login(base, site)
    replacement = uuid4().hex
    assert admin.patch(path + "/password", new_password=replacement)["id"] == uid
    account("/user", 401)
    site["password"] = replacement
    changed = queue.get(timeout=7)
    assert site["email"] in changed["To"] and replacement not in changed.get_body().get_content()
    assert "password" in str(changed["Subject"]).lower() and "reset" not in str(changed["Subject"]).lower()
    account = login(base, site)
    admin(path + "/password-reset-email", data={})
    email = queue.get(timeout=7)
    assert site["email"] in email["To"] and "reset" in str(email["Subject"]).lower()
    admin(path, 204, method="DELETE", params={"mode": "scheduled"})
    notice = queue.get(timeout=7)
    assert site["email"] in notice["To"] and "accountDeletionConfirm" in notice.get_body().get_content()
    account("/user")
    admin(path, 204, method="DELETE", params={"mode": "now"})
    assert sql(db, f"SELECT count(*) FROM users WHERE id={uid}") == "0"
    account("/user", 401)
    assert queue.empty()
    print("PASS create, duplicate, grant/revoke with existing SID, disable, reopen, password change, local SMTP and removal")
    return admin, other


def ownership(db, admin, other, people):
    primary, member, protected = people[:3]
    target = primary["id"]
    title = "Industrial " + uuid4().hex
    project = other("/projects", 201, data={"title": title, "description": SENTINEL})["id"]
    path = f"{PROJECTS}/{project}/owner"
    assert admin(PROJECTS, params={"q": SENTINEL})["total"] == 0
    assert admin(PROJECTS, params={"q": title, "owner_id": target})["total"] == 0
    rows = admin(PROJECTS, params={"q": title, "owner_id": member["id"], "sort_by": "owner"})
    item, = rows["items"]
    assert item["id"] == project and not item["description"] and not item["background_blur_hash"]
    assert "email" not in item["owner"] and not item["owner_protected"] and not item["owner_default"]
    assert admin.request(f"/projects/{project}", None).status_code in (403, 404)
    admin.patch(path, 409, owner_id=target, expected_owner_id=target)
    pid = int(sql(db, f"SELECT default_project_id FROM users WHERE id={member['id']}"))
    admin.patch(f"{PROJECTS}/{pid}/owner", 409, owner_id=target)
    operator = login(admin.base, protected)
    guarded = operator("/projects", 201, data={"title": uuid4().hex})["id"]
    admin.patch(f"{PROJECTS}/{guarded}/owner", 403, owner_id=target)
    assert admin.patch(path, owner_id=target, expected_owner_id=member["id"])["owner"]["id"] == target
    assert SENTINEL in admin(f"/projects/{project}")["description"]
    assert other.request(f"/projects/{project}", None).status_code in (403, 404)
    admin.patch(path, 409, owner_id=member["id"], expected_owner_id=member["id"])
    print("PASS scoped metadata, private content absent, protected and default projects, stale owner, transfer and ACLs")


def invitation_flows(db, files, admin, member, people):
    primary = people[0]["id"]
    allowed = admin("/teams", 201, data={"name": "Invited team", "description": SENTINEL})["id"]
    forbidden = member("/teams", 201, data={"name": "Private " + SENTINEL})["id"]
    app = Panel(admin.base)
    options = admin("/admin/teams", params={"q": "Invited"})
    assert options["items"] == [{"id": allowed, "name": "Invited team"}]
    assert admin("/admin/teams", params={"q": SENTINEL})["total"] == 0
    body = dict(name="Private pilot", skip_email_confirm=True, max_uses=1)
    admin(INVITES, 404, data=dict(body, team_ids=[allowed, forbidden]))
    admin(INVITES, 422, data=dict(body, max_uses=0))
    admin(INVITES, 422, data=dict(body, expires_at=(datetime.now(timezone.utc) - timedelta(seconds=5)).isoformat()))
    assert not admin(INVITES)["items"]
    link = admin(INVITES, 201, data=dict(body, team_ids=[allowed, allowed],
                                         expires_at=(datetime.now(timezone.utc) + timedelta(days=1)).isoformat()))
    secret, lid = link.pop("token"), link["id"]
    assert link.pop("$schema").endswith("/UserInviteLink.json")
    assert secret and link["teams"] == options["items"] and link["uses"] == 0
    persisted = admin(INVITES, params={"q": "PiLot"})
    assert persisted["items"] == [link] and secret not in json.dumps(persisted)
    assert admin(INVITES, params={"q": "unrelated"})["total"] == 0
    claim = {"token": secret}
    public = app(CHECK, data=claim)
    assert set(public) == {"$schema", "name", "teams", "skip_email_confirm"}
    assert public["teams"] == link["teams"] and public["name"] == link["name"]
    assert secret not in json.dumps(public)
    print("PASS #1 #2 #7 #100 invitation creation, managed-team scope, search, expiry, one-time secret display")
    with candidate(db, files, MODULES="administration") as alternate:
        limited = Panel(alternate+"/api", admin.bearer)
        limited("/admin/overview")
        limited(INVITES, 404)
        limited(CHECK, 404, data=claim)
        limited("/register", 404, data=dict(signup(), invite_token=secret))
    sql(db, f"UPDATE team_members SET admin=false WHERE team_id={allowed} AND user_id={primary}")
    assert app(CHECK, 404, data=claim)["code"] == 2005
    app("/register", 404, data=dict(signup(), invite_token=secret))
    sql(db, f"UPDATE team_members SET admin=true WHERE team_id={allowed} AND user_id={primary}")
    assert admin(INVITES)["items"][0]["uses"] == 0
    assert 400 <= app.request("/register", None, data=dict(signup(), username=people[0]["username"],
                                                            invite_token=secret)).status_code < 500
    assert admin(INVITES)["items"][0]["uses"] == 0
    candidates = [signup(), signup()]
    def enter(person):
        return app.request("/register", None, data=dict(person, invite_token=secret))
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = sorted(pool.map(enter, candidates), key=lambda r: r.status_code)
    assert [first.status_code, second.status_code] == [201, 404], [first.status_code, second.status_code]
    assert second.json()["code"] == 2005
    record = first.json()
    uid = record["id"]
    winner, = [person for person in candidates if person["username"] == record["username"]]
    learner = login(admin.base, winner)
    assert not learner("/user")["is_admin"]
    assert learner(f"/teams/{allowed}")["name"] == "Invited team"
    assert learner.request(f"/teams/{forbidden}", None).status_code in (403,404)
    assert sql(db, f"SELECT team_id,admin FROM team_members WHERE user_id={uid}") == f"{allowed}|f"
    assert sql(db, f"SELECT uses,max_uses FROM user_invite_links WHERE id={lid}") == "1|1"
    app(CHECK, 404, data=claim)
    admin(f"{INVITES}/{lid}", 204, method="DELETE")
    admin(f"{INVITES}/{lid}", 404, method="DELETE")
    assert sql(db, f"SELECT count(*) FROM user_invite_link_teams WHERE invite_link_id={lid}") == "0"
    learner(f"/teams/{allowed}")
    print("PASS invitation claim rollback, disabled service, team role loss, one final seat across two signups")
    spare = admin(INVITES, 201, data={"name": "No group"})
    other = {"token": spare["token"]}
    assert app(CHECK, data=other)["teams"] == []
    admin(f"{INVITES}/{spare['id']}", 204, method="DELETE")
    assert app(CHECK, 404, data=other)["code"] == 2005
    app("/register", 404, data=dict(signup(), invite_token=other["token"]))
    print("PASS #3 link revocation before and after registration, membership retained, replay blocked")
    return [secret, spare["token"]]


def rollback(db, admin, other, member, queue):
    sql(db, """CREATE FUNCTION reject_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN RAISE EXCEPTION 'intentional transaction rejection'; END;
                $$""")
    with deny_commit(db, "users", "UPDATE"):
        admin.patch(f"{USERS}/{member['id']}/password", 500, new_password=uuid4().hex)
    assert other("/user")["id"] == member["id"]
    assert queue.empty()
    print("PASS forced commit failure retains the old login and sends no password change message")


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg, files, log = root / "seed", root / "files", root / "audit.jsonl"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        cli(db, files, "migrate", "up")
        people = provision(db, files)
        grants = dict(SUPERADMIN_IDS=str(people[2]["id"]), USAGE_ADMIN_IDS=str(people[3]["id"]),
                      SETTINGS_ADMIN_IDS=str(people[4]["id"]))
        with local_relay() as (env, queue), candidate(
                db, files, RATELIMIT_NOAUTHLIMIT="90", AUDIT_ENABLED="true", AUDIT_LOGFILE=str(log),
                **grants, **{k.removeprefix("ASTERING_"): v for k, v in env.items()}) as host:
            admin, other = roles(db, host + "/api", people, queue)
            ownership(db, admin, other, people)
            secrets = invitation_flows(db, files, admin, other, people)
            rollback(db, admin, other, people[1], queue)
        counts = verify_journal(log, [*secrets, SENTINEL, admin.bearer, other.bearer, "@example.test",
                                     "Private pilot", *(row["password"] for row in people)])
        assert counts["admin.user.password.set"] == 1
        assert counts["admin.user.password_reset.sent"] == 1
        assert counts["admin.project.owner.changed"] == 1
        assert counts["admin.invite_link.created"] == counts["admin.invite_link.deleted"] == 2
        print("PASS committed events only, protected journal and no credentials, invitation URLs or user content")
        with candidate(db, files, **grants) as host:
            active = login(host+"/api", people[0])
            assert active("/admin/overview")["astering_modules"] == STANDARD
            active(f"{USERS}/{people[1]['id']}/password-reset-email", 412, data={})
            assert active(f"{USERS}/{people[1]['id']}", 409, method="DELETE")["code"] == 1053
            new_id = active(USERS, 201, data=signup())["id"]
            active(f"{USERS}/{new_id}", 503, method="DELETE")
            assert sql(db, f"SELECT count(*) FROM users WHERE id={new_id}") == "1"
        print("PASS mail and activity can be disabled independently from administration")


if __name__ == "__main__":
    main()
