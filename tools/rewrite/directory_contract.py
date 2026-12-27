"""Private .81 and candidate user lookup, profile and project search contracts."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import secrets
import subprocess as sp
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

from attachment_contention import wait_for_pair
from link_records import exchange
from restore import compose, created, database, dump, lab, out, psql, restore, verify_lab
from roundtrip import clients
from teams_contract import Side, OWNER, READER, EDITOR, OTHER, NAMES, stable
from traffic_http import candidate, sql


@contextmanager
def directory(common):
    with database("b" if common else "c") as db, TemporaryDirectory() as work:
        folder = Path(work)
        pg = folder / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        assert db in created
        flags = {"SERVICE_ENABLEOPENIDTEAMUSERSEARCH": "true" if common else "false",
                 "WEBHOOKS_ENABLED": "false", "MAILER_ENABLED": "false"}
        options = [opt for key, value in flags.items() for opt in ("-e", "ASTERING_" + key + "=" + value)]
        container = out(*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
                        "-e", "ASTERING_DATABASE_DATABASE=" + db, *options, "baseline")
        try:
            go = f'http://{lab["address"](container)}:3456/api'
            lab["wait_for_service"](go)
            _, *sessions = clients(go)
            headers = {n: s.headers["Authorization"] for n, s in zip(NAMES, sessions, strict=True)}
            for session in sessions:
                session.close()
            with candidate(db, folder, **flags) as rust:
                old, new = Side(go, headers, True), Side(rust + "/api", headers, False)
                yield db, old, new
        finally:
            sp.run(["docker", "stop", "-t", "8", container], check=True, stdout=sp.DEVNULL)


def path(query, project=None, version=2):
    route = "/users" if not project else f"/projects/{project}/" + ("users/search" if version == 2 else "projectusers")
    return route if query is None else route + "?" + urlencode({"q" if version == 2 else "s": query})


EMAIL = "secretalias@example.test"
PENDING = "unconfirmed@example.test"
DISPLAY = "Coral 水杉"
BOT = "bot-iris"
FIELDS = {"id", "username", "name", "created", "updated"}


def lookup(side, query, project=None, version=2, actor=OWNER):
    response = side(path(query, project, version), actor, version=version)
    doc = response.json()
    if version == 2:
        rows = doc["items"]
        count = len(rows)
        assert [doc[k] for k in ("page", "per_page", "total", "total_pages")] == [1, count, count, int(count > 0)]
    else:
        assert "x-pagination-result-count" not in response.headers
        if not project and not doc:
            assert doc is None
        rows = doc or []
    assert isinstance(rows, list) and len({r["id"] for r in rows}) == len(rows)
    for row in rows:
        allowed = FIELDS | ({"bot_owner_id"} if row["username"] == BOT else set())
        if side.legacy and project and query == EMAIL:
            assert row.get("email") == EMAIL
            allowed.add("email")
        assert set(row) == allowed, ("unexpected directory fields", set(row) ^ allowed)
    return {r["username"]: r["id"] for r in rows}


def profile(db, old, new):
    project = old.create("/projects", {"title": "Session limits"})
    share = old(f"/projects/{project}/shares", code=201, data={"permission": 2, "name": "Visit"}).json()
    with exchange(old.base, share) as guest:
        old.headers["link"] = guest.headers["Authorization"]
    expiry = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    for right in ("user", "users"):
        grant = old("/tokens", code=201, data={"permissions": {"other": [right]},
                    "expires_at": expiry, "title": "Lookup"}).json()
        old.headers[right] = "Bearer " + grant["token"]
    account = old("/user").json()
    uid = account["id"]
    sql(db, f"UPDATE users SET pending_email='{PENDING}' WHERE id={uid}")
    for side in (old, new):
        settings = side("/user/settings/general").json()
        settings.pop("$schema", None)
        for version in (1, 2):
            user = side("/user?id=999&username=other", version=version).json()
            assert user["id"] == uid and user["username"] == OWNER
            assert user["settings"] == settings and user["pending_email"] == PENDING
            assert user.get("email") == (account["email"] if version == 2 else None)
            assert not ({"password", "token", "session_id", "issuer", "subject", "status"} & user.keys())
            for route in ("/user", path("reader", version=version), path(None, project, version)):
                side(route, None, 401, version=version)
            side(path(None, project, version), OTHER, 403, version=version)
            linked = side("/user", "link", version=version).json()
            assert linked["id"] < 0 and not linked.get("email") and not linked.get("pending_email")
            for route in (path("reader", version=version), path(None, project, version)):
                side(route, "link", 403 if side.legacy and version == 2 else 401, version=version)
                side(route, "user", 401, version=version)
            scoped = side("/user", "user", version=version).json()
            assert scoped["id"] == uid and not scoped.get("email")
            assert scoped.get("pending_email") == (PENDING if side.legacy else None)
            side("/user", "users", 401, version=version)
            assert lookup(side, "reader", version=version, actor="users").keys() == {READER}
            side(path(None, project, version), "users", 401, version=version)
    sql(db, f"UPDATE users SET pending_email='' WHERE id={uid}")
    print("PASS SDK-302 current session, v1/v2 email, pending change, link and independent user/users keys")


def settings(side, name, email):
    data = {"name": DISPLAY, "discoverable_by_name": name, "discoverable_by_email": email}
    side("/user/settings/general", "search", method="PATCH", data=data)
    return data


def matches(side, target, uid, checks, *, actor=OWNER, project=None):
    for version in (1, 2):
        for query, visible in checks:
            found = lookup(side, query, project, version, actor).get(target)
            assert found == (uid if visible else None), (
                "visibility", side.legacy, actor, version, bool(project), query, visible)


def visibility(db, old, new, common):
    details = {"username": "search", "password": secrets.token_urlsafe(16)}
    uid = old.create("/register", details | {"email": EMAIL}, actor=None)
    old.headers["search"] = "Bearer " + old("/login", None, data=details).json()["token"]
    bot = old.create("/user/bots", {"name": "Misty", "username": BOT, "status": 0})
    project = old.create("/projects", {"title": "Directory"})
    root = f"/projects/{project}"
    old(root + "/users", code=201, data={"username": "search", "permission": 1})
    old(root + "/users", code=201, data={"username": EDITOR, "permission": 0})
    for side in (old, new):
        for version in (1, 2):
            for q in (None, " ", "%", "no-such-directory-user"):
                assert not lookup(side, q, version=version)
        matches(side, BOT, bot, [(BOT, True), ("Misty", True), ("iris", True)])
        matches(side, BOT, bot, [(BOT, False), ("Misty", False), ("iris", False)], actor=EDITOR)
        matches(side, BOT, bot, [(BOT, side.legacy), (None, side.legacy)], project=project)
    for writer, other, name, email in ((old, new, False, False), (new, old, True, False),
                                       (old, new, False, True), (new, old, False, False)):
        data = settings(writer, name, email)
        for version in (1, 2):
            user = other("/user", "search", version=version).json()
            assert user["name"] == DISPLAY and all(user["settings"][k] == v for k, v in data.items())
        for side in (old, new):
            unrestricted = not common
            matches(side, "search", uid, [
                ("search", unrestricted), ("SEARCH", unrestricted), ("sear", False),
                ("s_arch", unrestricted and side.legacy), ("%search", unrestricted),
                ("reader,search", unrestricted), ("reader, search", unrestricted and not side.legacy),
                ("Coral", name and unrestricted), ("水杉", name and unrestricted),
                (EMAIL, email and (unrestricted or side.legacy)), ("secretalias", False),
                (EMAIL.upper(), False), (PENDING, False)])
            matches(side, "search", uid, [
                (None, unrestricted), ("sear", unrestricted), ("水杉", unrestricted),
                (EMAIL, unrestricted and (side.legacy or email)), ("secretalias", unrestricted and side.legacy)],
                project=project, actor=EDITOR)
    print("PASS SDK-365,184", "common" if common else "ordinary",
          "profile roundtrip, name/email opt-ins, case, wildcard, segments and project scope")
    tid = new.create("/teams", {"name": "Colleagues"})
    team = f"/teams/{tid}"
    old(team + "/members", code=201, data={"username": "search"})
    for side in (old, new):
        matches(side, "search", uid, [("search", True), (EMAIL, False), ("Coral", False)])
        matches(side, "search", uid, [("search", True), ("水杉", True), (EMAIL, side.legacy)], project=project)
    sql(db, f"UPDATE teams SET external_id='mock',issuer='fixture' WHERE id={tid}")
    for side in (old, new):
        matches(side, "search", uid, [("Coral", True), (EMAIL, True), ("secretalias", False)])
        matches(side, "search", uid, [("Coral", False), (EMAIL, False)], actor=EDITOR)
        matches(side, "search", uid, [(EMAIL, True)], project=project)
    old(team, code=204, method="DELETE")
    new(root + "/users/search", code=204, method="DELETE")
    old(root + "/users", code=201, data={"username": BOT, "permission": 0})
    for side in (old, new):
        matches(side, "search", uid, [("Coral", False), (EMAIL, False)])
        matches(side, "search", uid, [("search", False), (None, False)], project=project)
        matches(side, BOT, bot, [(BOT, True), ("iris", True), (None, True)], project=project)
        matches(side, BOT, bot, [(BOT, False), ("Misty", False), (None, False)], project=project, actor=EDITOR)
    print("PASS", "common" if common else "ordinary", "shared external fixture, removal, bot visibility and project revocation")
    return bot


STATES = {
    "pending": "status=1",
    "disabled": "status=2",
    "locked": "status=3",
    "scheduled": "deletion_scheduled_at=now()+interval '2 days'",
    "own disabled bot": "status=2",
    "unrelated bot": "status=0",
    "own bot": "status=0",
    "old zero date": "deletion_scheduled_at=timestamp '0001-01-01'",
}


def state(db, old, new, reader, bot, label):
    is_bot = label.endswith("bot")
    target, uid = (BOT, bot) if is_bot else (READER, reader)
    actor = EDITOR if label == "unrelated bot" else OWNER
    available = label in ("own bot", "old zero date")
    refused = 404 if label == "unrelated bot" else 403
    project = old.create("/projects", {"title": "Member history"}, actor)
    tid = old.create("/teams", {"name": "Member history"}, actor)
    users = f"/projects/{project}/users"
    team = f"/teams/{tid}"
    add = team + "/members"
    direct, member = users + "/" + target, add + "/" + target
    toggle = member + "/admin"
    username = {"username": target}
    old(users, actor, 201, data=username | {"permission": 0})
    old(add, actor, 201, data=username)
    sql(db, f"UPDATE users SET {STATES[label]} WHERE id={uid}")
    # Old grants and private directory candidates have different purposes.
    for side in (old, new):
        visible = label != "unrelated bot" and (side.legacy or available)
        matches(side, target, uid, [(target, visible)], actor=actor)
        matches(side, target, uid, [(target, visible), (None, visible)], actor=actor, project=project)
        assert any(row["id"] == uid for row in side(users, actor).json()["items"])
        assert any(row["id"] == uid for row in side(team, actor).json()["members"])
    if not is_bot:
        for version in (1, 2):
            old("/user", target, 412 if label in ("disabled", "locked") else 200, version=version)
            current = label in ("scheduled", "old zero date")
            new("/user", target, 200 if current else 401, version=version)
            if not current:
                new(path(OWNER, version=version), target, 401, version=version)
                new(path(None, project, version), target, 401, version=version)
    if not available:
        before = stable(db, tid, project)
        for version in (1, 2):
            method = "POST" if version == 1 else "PUT"
            direct_denied = new(direct, actor, refused, method=method, version=version, data={"permission": 2})
            team_denied = new(toggle, actor, refused, version=version, data={})
            if refused == 404:
                assert direct_denied.json()["code"] == team_denied.json()["code"] == 1005
        assert stable(db, tid, project) == before
    # .81 allows the historical promotions even if the account is now disabled.
    promote = new if available else old
    promote(direct, actor, method="PUT", data={"permission": 2})
    assert promote(toggle, actor, data={}).json()["admin"]
    if is_bot or not available:
        mine = add + "/" + actor
        before = stable(db, tid, project)
        assert new(mine + "/admin", actor, 400, data={}).json()["code"] == 6011
        assert new(mine, actor, 400, method="DELETE").json()["code"] == 6011
        assert stable(db, tid, project) == before
    if not available:
        # A redundant PUT cannot be used to renew a stale grant.
        before = stable(db, tid, project)
        new(direct, actor, refused, method="PUT", data={"permission": 2})
        assert stable(db, tid, project) == before
    new(direct, actor, method="PUT", data={"permission": 1})
    assert not new(toggle, actor, data={}).json()["admin"]
    assert old(users, actor).json()["items"][0]["permission"] == 1
    assert not next(r for r in old(team, actor).json()["members"] if r["id"] == uid)["admin"]
    new(direct, actor, 204, method="DELETE")
    new(member, actor, 204, method="DELETE")
    assert not old(users, actor).json()["items"]
    assert len(old(team, actor).json()["members"]) == 1
    for version in (1, 2):
        before = stable(db, tid, project)
        create = "PUT" if version == 1 else "POST"
        first = new(users, actor, 201 if available else refused, method=create, version=version,
                    data=username | {"permission": 2})
        second = new(add, actor, 201 if available else refused, method=create, version=version,
                     data=username | {"admin": True})
        if available:
            old(direct, actor, 204, method="DELETE")
            old(member, actor, 204, method="DELETE")
        else:
            assert stable(db, tid, project) == before
            if refused == 404:
                assert first.json()["code"] == second.json()["code"] == 1005
    old_expected = 412 if label in ("disabled", "locked", "own disabled bot") else 201
    old(users, actor, old_expected, data=username | {"permission": 2})
    old(add, actor, old_expected, data=username | {"admin": True})
    if old_expected == 201:
        new(direct, actor, 204, method="DELETE")
        new(member, actor, 204, method="DELETE")
    sql(db, f"UPDATE users SET status=0,deletion_scheduled_at=NULL WHERE id={uid}")
    old(team, actor, 204, method="DELETE")
    print("PASS", label, "directory, historical promotion, last admin, downgrade, revoke and new invitation")


def duplicates(db, old, new, reader):
    project = old.create("/projects", {"title": "Duplicate grants"})
    users = f"/projects/{project}/users"
    old(users, code=201, data={"username": READER, "permission": 2})
    sql(db, f"""INSERT INTO users_projects(project_id,user_id,permission,created,updated)
            VALUES({project},{reader},0,now(),now());
            UPDATE users SET status=2 WHERE id={reader}""")
    levels = f"SELECT permission FROM users_projects WHERE project_id={project} AND user_id={reader} ORDER BY id"
    assert sql(db, levels).splitlines() == ["2", "0"]
    before = stable(db, 0, project)
    new(users + "/reader", code=403, method="PUT", data={"permission": 1})
    assert stable(db, 0, project) == before and sql(db, levels).splitlines() == ["2", "0"]
    old(users + "/reader", method="PUT", data={"permission": 1})
    assert sql(db, levels).splitlines() == ["1", "1"]
    new(users + "/reader", code=204, method="DELETE")
    assert not sql(db, f"SELECT id FROM users_projects WHERE user_id={reader} AND project_id={project}")
    sql(db, f"UPDATE users SET status=0 WHERE id={reader}")
    print("PASS mixed historical levels cannot raise any disabled user's grant, both revocable")


def missing_account(db, old, new):
    # A legacy dangling grant may outlive its account. Simulate this only
    # with a newly inserted disposable row, without deleting a fixture login.
    uid = int(sql(db, """INSERT INTO users(username,name,email,status,created,updated)
        VALUES('gone-directory','Lost Person','gone@example.test',0,now(),now()) RETURNING id"""))
    project = old.create("/projects", {"title": "Missing account"})
    root = f"/projects/{project}/users"
    old(root, code=201, data={"username": "gone-directory", "permission": 0})
    for side in (old, new):
        matches(side, "gone-directory", uid, [("gone-directory", True)], project=project)
    sql(db, f"DELETE FROM users WHERE id={uid} AND username='gone-directory'")
    assert sql(db, f"SELECT count(*) FROM users_projects WHERE user_id={uid} AND project_id={project}") == "1"
    for side in (old, new):
        matches(side, "gone-directory", uid, [("gone-directory", False)])
        matches(side, "gone-directory", uid, [("gone-directory", False), (None, False)], project=project)
        assert not side(root).json()["items"]
    print("PASS missing account withheld from global directory, project search and direct listing")


def waiting_changes(db, old, new, reader):
    assert db in created and type(reader) is int and reader > 0
    pid = old.create("/projects", {"title": "Queued permission"})
    tid = old.create("/teams", {"name": "Queued membership"})
    users = f"/projects/{pid}/users"
    add = f"/teams/{tid}/members"
    old(add, code=201, data={"username": READER})
    old(users, code=201, data={"username": READER, "permission": 0})
    before = stable(db, tid, pid)
    with ThreadPoolExecutor(2) as pool:
        # PostgreSQL must observe both writers blocked before the status change
        # commits. Closing the pipe aborts the transaction on any failed check.
        with sp.Popen([*psql, db], text=True, stdin=sp.PIPE, stdout=sp.PIPE) as pg:
            pg.stdin.write(f"""BEGIN;
                SET LOCAL lock_timeout='5s';
                SET LOCAL idle_in_transaction_session_timeout='12s';
                UPDATE users SET status=2 WHERE id={reader} RETURNING pg_backend_pid();
            """)
            pg.stdin.flush()
            blocker = int(pg.stdout.readline())
            writers = [
                pool.submit(new, users + "/reader", code=403, method="PUT", data={"permission": 2}),
                pool.submit(new, add + "/reader/admin", code=403, data={}),
            ]
            wait_for_pair(db, blocker, writers)
            pg.communicate("COMMIT;\n", timeout=8)
            assert pg.returncode == 0
        for writer in writers:
            writer.result()
    assert stable(db, tid, pid) == before
    assert sql(db, f"SELECT status FROM users WHERE id={reader}") == "2"
    sql(db, f"UPDATE users SET status=0 WHERE id={reader}")
    print("PASS in-flight disable precedes both blocked promotions, no write after state change")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    for common in (False, True):
        with directory(common) as (db, old, new):
            if not common:
                profile(db, old, new)
                missing_account(db, old, new)
            bot = visibility(db, old, new, common)
            if not common:
                reader = old("/user", READER).json()["id"]
                for label in STATES:
                    state(db, old, new, reader, bot, label)
                duplicates(db, old, new, reader)
                waiting_changes(db, old, new, reader)
