"""Cross-version team and project grants on private copies of the synthetic .81 database."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import secrets
import subprocess as sp
from tempfile import TemporaryDirectory
import time

import requests

from record_contention import compete
from archive_http import cli
from restore import compose, created, database, drive, dump, lab, out, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

NAMES = ("mapper", "reader", "editor", "visitor")
OWNER, READER, EDITOR, OTHER = NAMES
NAME = "Orchid"


@contextmanager
def pair(public):
    with database("b" if public else "c") as db, TemporaryDirectory() as work:
        folder = Path(work)
        pg = folder / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = folder / "files"
        files.mkdir()
        cli(db, files, "migrate", "up")
        os.chown(files, 1000, 1000)
        enabled = "true" if public else "false"
        assert db in created
        container = out(*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
                        "-v", str(files) + ":/private", "-e", "ASTERING_FILES_BASEPATH=/private",
                        "-e", "ASTERING_DATABASE_DATABASE=" + db,
                        "-e", "ASTERING_SERVICE_ENABLEPUBLICTEAMS=" + enabled,
                        "-e", "ASTERING_WEBHOOKS_ENABLED=false", "-e", "ASTERING_MAILER_ENABLED=false",
                        "baseline")
        try:
            go = f'http://{lab["address"](container)}:3456/api'
            lab["wait_for_service"](go)
            _, *sessions = clients(go)
            headers = {n: s.headers["Authorization"] for n, s in zip(NAMES, sessions, strict=True)}
            for session in sessions:
                session.close()
            with candidate(db, files, SERVICE_ENABLEPUBLICTEAMS=enabled,
                           WEBHOOKS_ENABLED="false", MAILER_ENABLED="false") as rust:
                old, new = Side(go, headers, True), Side(rust + "/api", headers, False)
                for side in (old, new):
                    assert side("/info").json()["public_teams_enabled"] is public
                yield db, files, old, new
        finally:
            sp.run(["docker", "stop", "-t", "8", container], check=True, stdout=sp.DEVNULL)


class Side:
    def __init__(self, base, headers, legacy):
        self.base, self.headers, self.legacy = base, headers, legacy

    def __call__(self, path, actor=OWNER, code=200, *, method=None, data=None, version=2, headers=None, files=None):
        verb = method or ("GET" if data is None and files is None else "POST")
        fields = {"Origin": lab["ORIGIN"], **(headers or {})}
        if actor is not None:
            fields["Authorization"] = self.headers[actor]
        with requests.Session() as client:
            client.trust_env = False
            reply = client.request(verb, self.base + f"/v{version}" + path, json=data, files=files,
                                   headers=fields, allow_redirects=False, timeout=15)
        if code is not None and reply.status_code != code:
            raise AssertionError(("old" if self.legacy else "new", verb, path, actor, code, reply.status_code))
        return reply

    def create(self, path, data, actor=OWNER):
        uid = self(path, actor, 201, data=data).json()["id"]
        assert type(uid) is int and uid > 0
        return uid


def ids(page):
    return {row["id"] for row in page["items"]}


def members(doc):
    assert not any(row.get("email") for row in doc["members"])
    return {row["username"]: row["admin"] for row in doc["members"]}


def stable(db, tid, pid=0):
    # Compare versions as well as IDs. Failed requests cannot quietly touch an
    # unchanged parent or replace membership rows with newly allocated ones.
    return sql(db, f"""SELECT
        (SELECT row(xmin::text,updated) FROM teams WHERE id={tid}),
        (SELECT array_agg(row(xmin::text,id,admin) ORDER BY id) FROM team_members WHERE team_id={tid}),
        (SELECT array_agg(row(xmin::text,id) ORDER BY id) FROM team_projects WHERE team_id={tid}),
        (SELECT row(xmin::text,updated) FROM projects WHERE id={pid}),
        (SELECT array_agg(row(xmin::text,id) ORDER BY id) FROM users_projects WHERE project_id={pid})""")


def notices(db, tid, expected):
    until = time.monotonic() + 6
    while True:
        rows = sql(db, f"""SELECT n.notifiable_id,n.notification#>>'{{doer,id}}' FROM notifications n
            WHERE n.name='team.member.added' AND n.notification#>>'{{team,id}}'='{tid}' ORDER BY n.id""")
        if rows.splitlines() == expected:
            return
        if time.monotonic() > until:
            raise AssertionError(("membership notification count", len(expected), len(rows.splitlines())))
        time.sleep(.2)


def membership(db, writer, other, users):
    originally = {"name": NAME, "description": "<p>Initial</p>", "is_public": True}
    created_team = writer("/teams", code=201, data=originally).json()
    tid = created_team["id"]
    team, add = f"/teams/{tid}", f"/teams/{tid}/members"
    mine, entry = add + "/mapper", add + "/reader"
    if writer.legacy:
        assert not created_team["members"]
    else:
        assert members(created_team) == {OWNER: True}
    for side in (writer, other):
        side(team, OTHER, 403)
        assert members(side(team).json()) == {OWNER: True}
        assert side(team).json()["max_permission"] == 2
        assert side(mine, code=400, method="DELETE").json()["code"] == 6006
        side(entry + "/admin", code=200 if side.legacy else 422, data={})
    # The receipt is driven by actual committed membership, not echoed fields.
    notices(db, tid, [])
    tags = {s: s(team).headers["ETag"] for s in (writer, other)}
    for side in (writer, other):
        side(team, code=304, headers={"If-None-Match": tags[side]})
    receipt = other(add, code=201, data={"username": READER}).json()
    expected = [f"{users[READER]}|{users[OWNER]}"]
    notices(db, tid, expected)
    for side in (writer, other):
        fresh = side(team, code=304 if side.legacy else 200, headers={"If-None-Match": tags[side]})
        if not side.legacy:
            assert fresh.headers["ETag"] != tags[side]
        assert members(side(team, READER).json()) == {OWNER: True, READER: False}
        before = stable(db, tid)
        assert side(add, code=409, data={"username": READER}).json()["code"] == 6005
        assert side(add, code=404, data={"username": "no-such-person"}).json()["code"] == 1005
        for path, verb, fields in [(team, "DELETE", None), (team, "PUT", originally),
                (team, "PATCH", {"description": "Denied"}), (add, "POST", {"username": EDITOR}),
                (entry + "/admin", "POST", {}), (mine, "DELETE", None)]:
            side(path, READER, 403, method=verb, data=fields)
            side(path, None, 401, method=verb, data=fields)
        assert side(mine + "/admin", code=400, data={}).json()["code"] == 6011
        assert side(mine, code=400, method="DELETE").json()["code"] == 6011
        assert stable(db, tid) == before
    assert writer(entry + "/admin", data={}).json()["admin"]
    assert other(team, READER).json()["max_permission"] == 2
    assert not other(entry + "/admin", READER, data={}).json()["admin"]
    assert writer(team, READER).json()["max_permission"] == 0
    other(team, data={"name": NAME + " II"}, method="PUT")
    row = writer(team).json()
    assert row["name"] == NAME + " II" and row["description"] == originally["description"]
    assert not row["is_public"]
    desc = "<p>A <strong>shared</strong> description</p>"
    writer(team, data={"description": desc}, method="PATCH")
    assert other(team).json()["description"] == desc
    for side in (writer, other):
        assert "shared" in side(team + "?format=markdown").json()["description"]
    other(team, data={"description": ""}, method="PATCH")
    assert writer(team).json()["description"] == (desc if other.legacy else "")
    writer(entry, READER, 204, method="DELETE")
    other(entry, code=204, method="DELETE")
    for side in (writer, other):
        side(team, READER, 403, headers={"If-None-Match": tags[side]})
    assert other(add, code=201, data=receipt).json()["id"] != receipt["id"]
    notices(db, tid, expected * 2)
    assert members(writer(team).json()) == {OWNER: True, READER: False}
    sql(db, f"UPDATE teams SET external_id='directory-id',issuer='fixture' WHERE id={tid}")
    for side in (writer, other):
        before = stable(db, tid)
        assert side(entry, READER, 412, method="DELETE").json()["code"] == 6010
        assert stable(db, tid) == before
        side(team, method="PUT", data={"name": "Managed", "external_id": "replacement"})
        assert sql(db, f"SELECT external_id,issuer FROM teams WHERE id={tid}") == "directory-id|fixture"
    other(team, code=204, method="DELETE")
    writer(team, code=404 if writer.legacy else 403, method="DELETE")
    writer(team, code=403)
    print("PASS", "old → Rust" if writer.legacy else "Rust → old",
          "team editing, roles, ETag, rollback, notifications, rejoin and external removal guard")


def public_catalog(db, old, new, enabled):
    private, public, second = [side.create("/teams", {"name": NAME + suffix, "is_public": flag})
             for side, suffix, flag in ((old, " Private", False), (new, " Public", True), (old, " Second", True))]
    path = "/teams?q=" + NAME
    for side in (old, new):
        side("/teams", None, 401)
        side("/teams", None, 401, data={"name": "Denied"})
        assert ids(side(path).json()) == {private, public, second}
        assert not ids(side(path, OTHER).json())
        visible = side(path + "&include_public=true", OTHER).json()
        assert ids(visible) == ({public, second} if enabled else set())
        assert visible["total"] == (2 if enabled and not side.legacy else 0)
        if enabled:
            assert all(members(team) == {OWNER: True} for team in visible["items"])
            pages = [side(path + f"&include_public=true&per_page=1&page={i}", OTHER).json() for i in (1, 2)]
            assert set.union(*(ids(v) for v in pages)) == {public, second}
        for tid in (public, private):
            side(f"/teams/{tid}", OTHER, 403)
        project = side.create("/projects", {"title": "Directory"}, OTHER)
        route = f"/projects/{project}/teams"
        before = stable(db, private, project)
        side(route, OTHER, 403, data={"team_id": private, "permission": 0})
        assert stable(db, private, project) == before
        side(route, OTHER, 201 if enabled else 403, data={"team_id": public, "permission": 0})
        if enabled:
            for reader in (old, new):
                row = reader(route, OTHER).json()["items"][0]
                assert row["id"] == public and row["name"] == NAME + " Public"
                assert members(row) == {OWNER: True}
            side(route + f"/{public}", OTHER, 204, method="DELETE")
    for tid in (private, public, second):
        old(f"/teams/{tid}", code=204, method="DELETE")
    print("PASS public discovery", "on" if enabled else "off", "nonmember search, detail denial, grants and pages")

def references(db, pid, task, uid):
    sql(db, f"""INSERT INTO task_assignees(task_id,user_id,created) VALUES({task},{uid},now());
        INSERT INTO subscriptions(entity_type,entity_id,user_id,created)
        VALUES(2,{pid},{uid},now()),(3,{task},{uid},now());
        INSERT INTO webhooks(project_id,target_url,events,created_by_id,created,updated)
        VALUES({pid},'https://127.0.0.1:1/lab','[]',{uid},now(),now())""")

    def count():
        return sql(db, f"""SELECT
            (SELECT count(*) FROM task_assignees WHERE task_id={task} AND user_id={uid}),
            (SELECT count(*) FROM subscriptions WHERE user_id={uid} AND
                ((entity_type=2 AND entity_id={pid}) OR (entity_type=3 AND entity_id={task}))),
            (SELECT count(*) FROM webhooks WHERE project_id={pid} AND created_by_id={uid})""")
    assert count() == "1|2|1"
    return count


def grants(db, writer, other, users):
    tid = writer.create("/teams", {"name": "Private roster"})
    team = f"/teams/{tid}"
    other(team + "/members", code=201, data={"username": READER})
    pid = other.create("/projects", {"title": "Parent"})
    child = writer.create("/projects", {"title": "Child", "parent_project_id": pid})
    leaf = other.create("/projects", {"title": "Leaf", "parent_project_id": child})
    project, node = f"/projects/{pid}", f"/projects/{leaf}"
    task = writer.create(node + "/tasks", {"title": "Inherited"})
    groups, people = project + "/teams", project + "/users"
    grant, direct = groups + f"/{tid}", people + "/reader"
    team_share = {"team_id": tid, "permission": 0}
    user_share = {"username": READER, "permission": 1}
    writer(groups, code=201, data=team_share)
    other(people, code=201, data={"username": OTHER, "permission": 0})
    for side in (writer, other):
        assert side(node, READER).json()["max_permission"] == 0
        side(node + "/tasks", READER, 403, data={"title": "Not written"})
        side(groups, EDITOR, 403)
        side(people, EDITOR, 403)
        side(people + "/search", EDITOR, 403)
        hidden = side(groups, OTHER).json()["items"][0]
        assert hidden["id"] == tid and hidden["permission"] == 0
        assert not hidden["name"] and not hidden["members"] and not hidden["created_by"]
        private_result = side(groups + "?q=Private", OTHER).json()
        assert not private_result["items"] and private_result["total"] == 0
        assert not ids(side(people + "/search?q=reader", OTHER).json())
        assert ids(side(people + "/search?q=reader").json()) == {users[READER]}
        assert members(side(groups + "?q=Private", READER).json()["items"][0]) == {OWNER: True, READER: False}
        before = stable(db, tid, pid)
        assert side(groups, code=409, data=team_share).json()["code"] == 6004
        side(grant, READER, 403, method="PUT", data={"permission": 2})
        side(grant, READER, 403, method="DELETE")
        side(people, OTHER, 403, data=user_share)
        assert stable(db, tid, pid) == before
    other(people, code=201, data=user_share)
    for side in (writer, other):
        assert side(node, READER).json()["max_permission"] == 1
        assert ids(side(people + "/search?q=reader", READER).json()) == {users[READER]}
        assert ids(side(people + "/search?q=reader", OTHER).json()) == {users[READER]}
        pages = [side(people + f"?per_page=1&page={i}", OTHER).json() for i in (1, 2)]
        assert all(page["total"] == 2 and len(page["items"]) == 1 for page in pages)
        assert {page["items"][0]["id"] for page in pages} == {users[READER], users[OTHER]}
        assert all(not page["items"][0].get("email") for page in pages)
        before = stable(db, tid, pid)
        assert side(people, code=409, data=user_share).json()["code"] == 7002
        side(direct, READER, 403, method="PUT", data={"permission": 2})
        side(direct, READER, 403, method="DELETE")
        assert stable(db, tid, pid) == before
    writer.create(node + "/tasks", {"title": "Allowed"}, READER)
    usage = references(db, leaf, task, users[READER])
    writer(grant, data={"permission": 2}, method="PUT")
    other(direct, data={"permission": 0}, method="PUT")
    assert writer(node, READER).json()["max_permission"] == 2
    other(grant, code=204, method="DELETE")
    assert usage() == "1|2|1"
    assert writer(node, READER).json()["max_permission"] == 0
    assert writer(grant, code=403, method="DELETE").json()["code"] == 6007
    writer(direct, code=204, method="DELETE")
    assert other(direct, code=403, method="DELETE").json()["code"] == 7003
    for side in (writer, other):
        side(node, READER, 403)
        side(f"/tasks/{task}", READER, 403)
        assert side(node, OTHER).json()["max_permission"] == 0
    assert usage() == "0|0|0"
    other(team, code=204, method="DELETE")
    print("PASS SDK-178..186", "old → Rust" if writer.legacy else "Rust → old",
          "three levels, private roster, direct paging, search, escalations and last-path cleanup")


def delete_tree(db, files, writer, other, users):
    tid = writer.create("/teams", {"name": "Media team"})
    team = f"/teams/{tid}"
    other(team + "/members", code=201, data={"username": READER})
    pid = other.create("/projects", {"title": "Media parent"})
    writer(f"/projects/{pid}/teams", code=201, data={"team_id": tid, "permission": 1})
    child = writer.create("/projects", {"title": "Media child", "parent_project_id": pid})
    task = other.create(f"/projects/{child}/tasks", {"title": "Inherited"})
    usage = references(db, child, task, users[READER])
    sid = other.create("/compass/spaces", {"team_id": tid, "theme": "ink", "title": "Resources"})
    space = f"/compass/spaces/{sid}"
    # Files created by the non-root .81 process are readable in both sandboxes.
    legacy = writer if writer.legacy else other
    photo = drive["png"]()
    fid = legacy("/drive/files", READER, files={"file": ("clock.png", photo, "image/png")}).json()["file_id"]
    image = space + f"/images/{fid}"
    eid = writer.create(space + "/entries", {"title": "Observation", "state": "active", "kind": "principle",
                        "theme": "inherit", "content": f'<img data-compass-image="{fid}">'}, READER)
    other(space, data={"revision": 1, "background_file_id": fid}, method="PATCH")
    invite = int(sql(db, f"""INSERT INTO user_invite_links(name,token_hash,created_by_id,created,updated)
                VALUES('No redemption','unused-{tid}',{users[OWNER]},now(),now()) RETURNING id"""))
    sql(db, f"INSERT INTO user_invite_link_teams(invite_link_id,team_id,created) VALUES({invite},{tid},now())")
    check = f"""SELECT (SELECT count(*) FROM teams WHERE id={tid}),
        (SELECT count(*) FROM team_members WHERE team_id={tid}),
        (SELECT count(*) FROM team_projects WHERE team_id={tid}),
        (SELECT count(*) FROM user_invite_link_teams WHERE team_id={tid}),
        (SELECT count(*) FROM compass_spaces WHERE id={sid}),
        (SELECT count(*) FROM compass_entries WHERE space_id={sid}),
        (SELECT count(*) FROM compass_revisions WHERE entry_id={eid}),
        (SELECT count(*) FROM compass_entry_media WHERE space_id={sid}),
        (SELECT count(*) FROM compass_media WHERE space_id={sid})"""
    populated = sql(db, check)
    assert all(int(n) > 0 for n in populated.split("|")), populated
    tags = {}
    for side in (writer, other):
        image_response = side(image)
        assert image_response.content == photo
        tags[side] = image_response.headers["ETag"]
    # Both versions remove Compass rows first. A late exception must restore
    # the whole unit, including invitation links and project access.
    sql(db, f"""CREATE FUNCTION stop_team_delete() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
        CREATE TRIGGER synthetic_rollback BEFORE DELETE ON teams
        FOR EACH ROW WHEN (OLD.id={tid}) EXECUTE FUNCTION stop_team_delete()""")
    try:
        writer(team, code=500, method="DELETE")
        assert sql(db, check) == populated and usage() == "1|2|1"
        assert other(image).content == photo
        assert other(f"/projects/{child}", READER).json()["max_permission"] == 1
    finally:
        sql(db, "DROP TRIGGER synthetic_rollback ON teams; DROP FUNCTION stop_team_delete()")
    writer(team, code=204, method="DELETE")
    assert sql(db, check) == "0|0|0|0|0|0|0|0|0" and usage() == "0|0|0"
    assert sql(db, f"SELECT count(*) FROM user_invite_links WHERE id={invite}") == "1"
    for side in (writer, other):
        side(space, code=404)
        side(image, code=404, headers={"If-None-Match": tags[side]})
        side(f"/projects/{child}", READER, 403)
        assert side(f"/drive/files/{fid}/download", READER).content == photo
    assert (files / str(fid)).read_bytes() == photo
    print("PASS SDK-283", "old" if writer.legacy else "Rust", "injected rollback, team grants, invite "
          "association, Compass/history/media cleanup, original Drive bytes retained")


def request_shapes(db, writer, other, version):
    v2 = version == 2
    create, update = ("POST", "PUT") if v2 else ("PUT", "POST")
    extra = {"unknown": "metadata"}
    name = {"name": "Validation"}
    if v2:
        before = sql(db, "SELECT count(*) FROM teams")
        for invalid in (["x"], name | extra, name | {"max_permission": 2}):
            writer("/teams", code=422, data=invalid)
        assert sql(db, "SELECT count(*) FROM teams") == before
    team = writer("/teams", code=201, method=create, version=version,
                  data=name if v2 else name | extra).json()
    tid = team["id"]
    path = f"/teams/{tid}"
    add = path + "/members"
    body = other(path, version=version).json()
    if v2:
        assert body["max_permission"] == 2
        before = stable(db, tid)
        for invalid in (["x"], name | extra):
            writer(path, code=422, method="PUT", data=invalid)
        for invalid in (["x"], {"username": ""}, {"username": READER, "admin": "yes"},
                        {"username": READER, "team_id": tid}, {"username": READER} | extra):
            writer(add, code=422, data=invalid)
        assert stable(db, tid) == before
    # Real GET bodies contain server-managed fields. PUT accepts them and must
    # leave membership, creator and external linkage intact.
    writer(path, method=update, version=version, data=body if v2 else body | extra)
    if v2 and not writer.legacy:
        writer(path, method=update, data=body | {"id": 1234567, "members": [], "created_by": {},
                                                "external_id": "forged", "max_permission": 0})
    row = other(path).json()
    assert row["created_by"]["username"] == OWNER and members(row) == {OWNER: True}
    assert not row["external_id"] and row["max_permission"] == 2
    member = {"username": READER}
    receipt = writer(add, code=201, method=create, version=version,
                     data=member if v2 else member | extra).json()
    other(add + "/reader", code=204, method="DELETE")
    replay = writer(add, code=201, method=create, version=version, data=receipt).json()
    assert replay["username"] == READER and replay["id"] != receipt["id"]
    pid = other.create("/projects", {"title": "Request body"})
    for plural, key, recipient, wrong in [
            ("teams", "team_id", tid, {"username": OTHER}),
            ("users", "username", EDITOR, {"team_id": tid})]:
        root = f"/projects/{pid}/{plural}"
        item = root + f"/{recipient}"
        valid = {key: recipient, "permission": 1}
        extensions = extra | wrong | {"project_id": pid + 1}
        before = stable(db, tid, pid)
        if v2:
            for invalid in (["x"], valid | wrong, valid | extra, valid | {"project_id": pid}):
                writer(root, code=422, data=invalid)
        for level in (-1, 3):
            expected = 422 if v2 and writer.legacy and level == 3 else 400
            denied = writer(root, code=expected, version=version, method=create,
                            data=valid | {"permission": level})
            if expected == 400:
                assert denied.json()["code"] == (2004 if writer.legacy and level == 3 else 9001)
        assert stable(db, tid, pid) == before
        grant = writer(root, code=201, method=create, version=version,
                       data=valid if v2 else valid | extensions).json()
        assert set(grant) == {"id", key, "permission", "created", "updated"}
        assert grant[key] == recipient and grant["permission"] == 1
        if v2:
            before = stable(db, tid, pid)
            for invalid in (["x"], grant | wrong, grant | extra, grant | {"project_id": pid}):
                writer(item, method=update, code=422, data=invalid)
            assert stable(db, tid, pid) == before
        echoed = grant if v2 else grant | extensions
        writer(item, method=update, version=version, data=echoed)
        other(item, method=update, version=version, data=echoed | {"permission": 0})
        assert writer(root).json()["items"][0]["permission"] == 0
        deleted = other(item, method="DELETE", code=204 if v2 else 200, version=version)
        if not v2:
            assert deleted.json() == {"message": "Successfully deleted."}
        assert not writer(root).json()["items"]
    other(path, method="DELETE", code=204)
    print("PASS", "old" if writer.legacy else "Rust", f"v{version}", "team/member/grants validation, "
          "server fields, full response replay and cross-version updates")


def search_username(db, old, new):
    uid = old.create("/register", {"username": "search", "password": secrets.token_urlsafe(16),
                                   "email": "search@example.test"}, actor=None)
    for writer, other in [(old, new), (new, old)]:
        for version in (2, 1):
            pid = old.create("/projects", {"title": "Search collision"})
            root = f"/projects/{pid}/users"
            target = root + "/search"
            writer(root, code=201, method="POST" if version == 2 else "PUT",
                   version=version, data={"username": "search", "permission": 0})
            query = target + "?q=search" if version == 2 else f"/projects/{pid}/projectusers?s=search"
            matches = writer(query, version=version).json()
            assert uid in {row["id"] for row in (matches["items"] if version == 2 else matches)}
            before = stable(db, 0, pid)
            writer(target, READER, 403, version=version, method="PUT" if version == 2 else "POST",
                   data={"permission": 2})
            writer(target, READER, 403, version=version, method="DELETE")
            assert stable(db, 0, pid) == before
            writer(target, version=version, method="PUT" if version == 2 else "POST", data={"permission": 1})
            permission = f"SELECT permission FROM users_projects WHERE user_id={uid} AND project_id={pid}"
            assert sql(db, permission) == "1"
            row = other(root).json()["items"][0]
            assert row["id"] == uid and row["permission"] == 1
            writer(target, version=version, method="DELETE", code=204 if version == 2 else 200)
            assert not sql(db, permission) and not other(root).json()["items"]
    print("PASS registered username search, distinct GET and v1/v2 project grant writes and denials")


def contested(db, old, new, users):
    # Race real independent HTTP requests without If-Match. The candidate must
    # preserve the last admin and clean up rights across different endpoints.
    with ThreadPoolExecutor(2) as pool:
        for _ in range(3):
            tid = old.create("/teams", {"name": "Roles"})
            team = f"/teams/{tid}"
            add = team + "/members"
            old(add, code=201, data={"username": EDITOR, "admin": True})
            old(add, code=201, data={"username": READER})
            replies = compete(pool, lambda: new(add + "/mapper", OWNER, None, method="DELETE"),
                               lambda: new(add + "/editor", EDITOR, None, method="DELETE"))
            assert sorted(r.status_code for r in replies) == [204, 400]
            assert next(r for r in replies if r.status_code == 400).json()["code"] == 6011
            roster = members(old(team, READER).json())
            assert roster in ({OWNER: True, READER: False}, {EDITOR: True, READER: False})
            admin = next(name for name, flag in roster.items() if flag)
            pid = old.create("/projects", {"title": "Rights"}, admin)
            root = f"/projects/{pid}"
            old(root + "/teams", admin, 201, data={"team_id": tid, "permission": 1})
            old(root + "/users", admin, 201, data={"username": READER, "permission": 1})
            task = old.create(root + "/tasks", {"title": "Pending"}, admin)
            usage = references(db, pid, task, users[READER])
            compete(pool, lambda: new(add + "/reader", READER, 204, method="DELETE"),
                    lambda: new(root + "/users/reader", admin, 204, method="DELETE"))
            assert usage() == "0|0|0"
            old(root, READER, 403)
            old(team, admin, 204, method="DELETE")
    print("PASS 3 Rust admin exit races and 3 concurrent team exit/direct revokes, checked on old")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", choices=("all", "core", "inputs"), default="all")
    scope = parser.parse_args().scope
    os.umask(0o077)
    verify_lab()
    with pair(False) as (db, files, old, new):
        users = {user: old("/user", user).json()["id"] for user in NAMES}
        if scope != "core":
            search_username(db, old, new)
            for writer, other in [(old, new), (new, old)]:
                for version in (2, 1):
                    request_shapes(db, writer, other, version)
        if scope != "inputs":
            contested(db, old, new, users)
            public_catalog(db, old, new, False)
            for writer, other in [(old, new), (new, old)]:
                membership(db, writer, other, users)
                grants(db, writer, other, users)
                delete_tree(db, files, writer, other, users)
    if scope != "inputs":
        with pair(True) as (db, files, old, new):
            public_catalog(db, old, new, True)
