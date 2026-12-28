"""Astering time tracking. Only private restores of the synthetic .81 database."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
from uuid import uuid4

import requests

from attachment_contention import hold_project, wait_for_pair
from identity_contract import login, user
from record_contention import compete
from restore import ROOT, database, dump, lab, old, restore, verify_lab
from traffic_http import Peer, candidate, sql

ENTRIES = "/time-entries"
STOP = ENTRIES + "/timer/stop"
MARKER = "private-" + uuid4().hex
EVENTS = ("timer.created", "timer.updated", "timer.deleted")
FROM = "2026-03-08T01:30:00-05:00"
TO = "2026-03-08T03:30:00-04:00"
SPAN = dict(start_time=FROM, end_time=TO)


class Api:
    def __init__(self, base, token=None):
        self.base, self.token = base, token

    def send(self, path, body=None, code=200, method=None, headers=None, params=None):
        h = {"Origin": lab["ORIGIN"]}
        if self.token:
            h["Authorization"] = "Bearer " + self.token
        if method == "PATCH":
            h["Content-Type"] = "application/json-patch+json" if isinstance(body, list) else "application/merge-patch+json"
        verb = method or ("GET" if body is None else "POST")
        with requests.Session() as session:
            session.trust_env = False
            result = session.request(verb, self.base + "/v2" + path, json=body, params=params,
                                     headers={**h, **(headers or {})}, timeout=18, allow_redirects=False)
        if code is not None and result.status_code != code:
            raise AssertionError((verb, path, code, result.status_code))
        if result.status_code >= 400:
            assert MARKER not in result.text
        return result

    def __call__(self, *args, **kwargs):
        result = self.send(*args, **kwargs)
        return result.json() if result.content and result.status_code < 300 else {}

    def add(self, path, **body):
        return self(path, body, 201)["id"]

    def key(self, permissions):
        expires = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
        result = self("/tokens", dict(title="time QA", permissions=permissions, expires_at=expires), 201)
        return Api(self.base, result["token"]), "/tokens/" + str(result["id"])


def ids(data):
    return [x["id"] for x in data["items"]]


def path(entry):
    return ENTRIES + "/" + str(entry)


def records(db):
    return sql(db, "SELECT row_to_json(t) FROM time_entries t ORDER BY t.id")


def match(api, url):
    tag = api.send(url).headers["ETag"]
    assert tag.startswith('"') and tag.endswith('"')
    api(url, code=304, headers={"If-None-Match": tag})
    return {"If-Match": tag}


def event(stream, name, entry, owner):
    received = stream.receive()
    assert received["event"] == "timer." + name
    body = received["data"]
    assert body["id"] == entry and body["user_id"] == owner
    return body


def setup(api):
    project = api.add("/projects", title="Time study")
    task = api.add(f"/projects/{project}/tasks", title="Only current membership")
    return project, task


def discovery(base, time_only):
    for api, expected in [(Api(base), ["administration", "invitations", "time_tracking"]),
                          (Api(time_only), ["time_tracking"])]:
        info = api("/info")
        assert not info["enabled_pro_features"] and sorted(info["astering_modules"]) == sorted(expected)
    print("PASS independent module discovery, defaults and explicit time-only instance")


def manual(db, owner, member, uid, other, project, task):
    root, item = f"/projects/{project}", f"/tasks/{task}"
    a = owner(ENTRIES, dict(SPAN, task_id=task, user_id=other, comment=MARKER), 201)
    b = member(ENTRIES, dict(SPAN, project_id=project, user_id=uid, comment="Overlap"), 201)
    assert a["user_id"] == uid and b["user_id"] == other
    assert a["project_id"] == 0 and b["task_id"] == 0
    assert a["start_time"] == "2026-03-08T06:30:00Z" and a["end_time"] == "2026-03-08T07:30:00Z"
    assert ids(owner(root + ENTRIES)) == [a["id"], b["id"]]
    assert ids(member(item + ENTRIES)) == [a["id"]]
    url = path(a["id"])
    assert owner(url)["max_permission"] == 2 and member(url)["max_permission"] == 0
    assert owner(item + "?expand=time_entries_count")["time_entries_count"] == 1
    assert member(root + "/tasks?expand=time_entries_count")["items"][0]["time_entries_count"] == 1
    tag = match(owner, url)
    member(url, dict(SPAN, task_id=task, comment="forbidden"), 403, "PUT")
    member(url, {"comment": "forbidden"}, 403, "PATCH")
    owner(path(b["id"]), code=403, method="DELETE")
    moved = owner(url, {**owner(url), "id": b["id"], "user_id": other, "task_id": 0,
                        "project_id": project, "comment": "moved"}, method="PUT", headers=tag)
    assert moved["id"] == a["id"] and moved["user_id"] == uid and moved["created"] == a["created"]
    assert moved["task_id"] == 0 and moved["project_id"] == project and not ids(owner(item + ENTRIES))
    before = records(db)
    for method, payload in [("PUT", moved), ("PATCH", {"comment": "bad"}), ("DELETE", None)]:
        owner(url, payload, 412, method, headers=tag)
    owner(url, [{"op": "test", "path": "/user_id", "value": other}], 409, "PATCH")
    assert before == records(db)
    latest = owner(url, [{"op": "test", "path": "/id", "value": a["id"]},
                         {"op": "replace", "path": "/comment", "value": "review"}], method="PATCH")
    assert latest["comment"] == "review"
    merged = owner(url, dict(project_id=0, task_id=task, comment=MARKER), method="PATCH")
    assert merged["task_id"] == task and merged["project_id"] == 0
    assert merged["start_time"] == a["start_time"] and merged["end_time"] == a["end_time"]
    member(path(b["id"]), code=204, method="DELETE", headers=match(member, path(b["id"])))
    member(path(b["id"]), code=404, method="DELETE")
    print("PASS SDK 160 243 290 291 293-296 task/project, authors, overlap, counts, full PUT, both PATCH formats and ETag races")
    return a["id"]


def filters(api, project, task, uid, first):
    # US spring transition: the local 8th runs from 05:00Z to 04:00Z.
    data = [(stamp, api.add(ENTRIES, project_id=project, start_time=stamp, end_time=stamp,
                            comment="Sample 100%")) for stamp in (
        "2026-03-08T04:59:59Z", "2026-03-08T05:00:00Z", "2026-03-09T03:59:59Z", "2026-03-09T04:00:00Z")]
    local = dict(filter="start_time >= 2026-03-08 && start_time < 2026-03-09",
                 filter_timezone="America/New_York")
    assert ids(api(ENTRIES, params=local)) == [data[1][1], first, data[2][1]]
    assert ids(api(ENTRIES, params={**local, "filter_timezone": "UTC"})) == [data[0][1], data[1][1], first]
    assert ids(api(ENTRIES, params={"q": "SAMPLE 100%"})) == [x[1] for x in data]
    assert ids(api(ENTRIES, params={"q": "%"})) == [x[1] for x in data]
    f = f"(project_id = {project} && user_id in {uid},999999) && task_id = {task} && end_time != null"
    assert ids(api(ENTRIES, params={"filter": f})) == [first]
    page = api(ENTRIES, params={**local, "page": 2, "per_page": 2})
    assert page["total"] == 3 and page["total_pages"] == 2 and ids(page) == [data[2][1]]
    assert api(ENTRIES + "?page=&per_page=")["total"] == 5
    for invalid in [{"page": 0}, {"per_page": -1}, {**local, "filter_timezone": "Unknown/Zone"}]:
        api(ENTRIES, code=422, params=invalid)
    for f, failure in [("priority = 2", 18003), ("start_time > null", 18004), ("user_id = NaN", 18004)]:
        response = api.send(ENTRIES, code=400, params={"filter": f})
        assert response.json()["code"] == failure
    print("PASS time filters across DST, timezone override, literal search, ties, pagination and invalid fields")


def invalid(db, api, project, task, entry):
    before = records(db)
    for payload, code in [
        ({}, 18002), (dict(project_id=project, task_id=task), 18002),
        (dict(task_id=-1), 18002), (dict(project_id=project, start_time=TO, end_time=FROM), 18007),
        (dict(project_id=project, start_time="2095-01-01T00:00:00Z"), 18008),
    ]:
        assert api.send(ENTRIES, payload, 400).json()["code"] == code
    url = path(entry)
    for body in [[], {"task_id": "1"}, {"project_id": project, "bad": True},
                 {"start_time": "not-a-time"}, {"comment": "\0", "project_id": project, **SPAN}]:
        api(ENTRIES, body, 422)
        api(url, body, 422, "PUT")
    for patch in [[{"op": "replace", "path": "/user_id", "value": 2}],
                  [{"op": "copy", "from": "", "path": "/comment"}], {"user_id": 2}, {"extra": 0}]:
        api(url, patch, 422, "PATCH")
    assert api.send(url, {"end_time": None}, 400, "PATCH").json()["code"] == 18006
    assert api.send(url, {"comment": "bad"}, 400, "PUT").json()["code"] == 18006
    assert before == records(db)
    print("PASS XOR destinations, negative/future clock, malformed bodies, read-only patches and no reopening")


def authorization(db, owner, other, project, task, entry):
    root, item, url = f"/projects/{project}", f"/tasks/{task}", path(entry)
    share = owner(root + "/shares", {"name": "Time test", "permission": 2}, 201)
    auth = owner("/shares/" + share["hash"] + "/auth", {})
    link = Api(owner.base, auth["token"])
    catalog = owner("/routes")
    assert all("time_entries" in section for section in [catalog, catalog["tasks"], catalog["projects"]])
    grants = dict(time_entries=["read_all", "read_one", "create", "update", "delete", "timer_stop"],
                  tasks=["read_one", "time_entries"], projects=["time_entries"])
    full, key = owner.key(grants)
    limited, _ = owner.key({"time_entries": ["read_all"]})
    task_only, _ = owner.key({"tasks": ["read_one"]})
    before = records(db)
    for route in [ENTRIES, root + ENTRIES, item + ENTRIES]:
        assert full(route)["total"] > 0
        assert not ids(link(route)) and not ids(other(route))
        Api(owner.base)(route, code=401)
        if route != ENTRIES:
            limited(route, code=401)
    for visitor, denied in [(Api(owner.base), 401), (link, 403), (other, 403), (limited, 401)]:
        visitor(url, code=denied)
        visitor(url, dict(SPAN, task_id=task), denied, "PUT")
        visitor(url, {"comment": "Denied"}, denied, "PATCH")
        visitor(url, code=denied, method="DELETE")
        visitor(ENTRIES, dict(task_id=task), denied)
        visitor(STOP, code=404 if visitor is other else denied, method="POST")
    assert "time_entries_count" not in link(item + "?expand=time_entries_count")
    assert full(item + "?expand=time_entries_count")["time_entries_count"] == 1
    task_only(item + "?expand=time_entries_count", code=401)
    assert "time_entries_count" not in task_only(item)
    assert ids(limited(ENTRIES)) == ids(owner(ENTRIES))
    assert before == records(db)
    active = full.add(ENTRIES, project_id=project)
    assert full(STOP, method="POST")["id"] == active
    full(STOP, method="POST", code=412, headers={"If-Match": "*"})
    full(path(active), {"comment": "label"}, method="PATCH")
    full(path(active), code=204, method="DELETE")
    owner(key, code=204, method="DELETE")
    owner(root + "/shares/" + str(share["id"]), code=204, method="DELETE")
    assert link.send(ENTRIES, code=400).json()["code"] == 13003
    full(ENTRIES, code=401)
    print("PASS share and anonymous isolation, external member, per-operation API key scopes and revocation")


def timer(db, owner, member, uid, other, project, task):
    project_body = dict(project_id=project, comment="replacement")
    task_body = dict(task_id=task, comment="current")
    active = {"filter": f"user_id = {uid} && end_time = null"}
    with Peer(owner.base + "/v2/ws") as feed, Peer(owner.base + "/v2/ws") as guest:
        feed.listen(owner.token, *EVENTS)
        guest.listen(member.token, *EVENTS)
        old_id = owner.add(ENTRIES, **task_body)
        event(feed, "created", old_id, uid)
        old_tag = match(owner, path(old_id))
        parallel = member.add(ENTRIES, **task_body)
        event(guest, "created", parallel, other)
        completed = owner.add(ENTRIES, **SPAN, **task_body)
        event(feed, "created", completed, uid)
        assert ids(owner(ENTRIES, params=active)) == [old_id]
        owner(ENTRIES, project_body, 412, headers={"If-None-Match": "*"})
        with_rollback = records(db)
        sql(db, """CREATE FUNCTION fail_time() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN RAISE EXCEPTION 'synthetic commit failure'; END; $$;
            CREATE CONSTRAINT TRIGGER rollback_time AFTER INSERT ON time_entries
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_time()""")
        try:
            owner(ENTRIES, project_body, 500)
        finally:
            sql(db, "DROP TRIGGER rollback_time ON time_entries; DROP FUNCTION fail_time()")
        assert records(db) == with_rollback and feed.receive(.25) is None
        new = owner(ENTRIES, project_body, 201, headers=old_tag)
        stopped = event(feed, "updated", old_id, uid)
        event(feed, "created", new["id"], uid)
        assert datetime.fromisoformat(stopped["end_time"]) <= datetime.fromisoformat(new["start_time"])
        assert owner(path(old_id))["end_time"] == stopped["end_time"]
        owner(STOP, code=412, method="POST", headers=old_tag)
        assert ids(member(ENTRIES, params=active)) == [new["id"]]
        actual = owner(STOP, method="POST", headers=match(owner, path(new["id"])))
        assert actual["id"] == new["id"] and actual["end_time"]
        event(feed, "updated", new["id"], uid)
        assert owner.send(STOP, code=404, method="POST").json()["code"] == 18005
        assert member(STOP, method="POST")["id"] == parallel
        event(guest, "updated", parallel, other)
        owner(path(completed), code=204, method="DELETE")
        event(feed, "deleted", completed, uid)
        assert feed.receive(.2) is None and guest.receive(.2) is None
    print("PASS SDK 292 per-user timer switch, independent manual work, rollback, strong preconditions, private WS events")


def contention(db, owner, twin, uid, project):
    payload = dict(project_id=project, comment="competing timer")
    active = {"filter": f"user_id = {uid} && end_time = null"}
    with ThreadPoolExecutor(max_workers=2) as pool:
        for i in range(4):
            with hold_project(db, project) as lock:
                headers = {"If-None-Match": "*"} if i % 2 else {}
                jobs = [pool.submit(api.send, ENTRIES, payload, None, headers=headers) for api in (owner, twin)]
                wait_for_pair(db, lock, jobs)
            replies = [job.result() for job in jobs]
            statuses = sorted(r.status_code for r in replies)
            assert statuses == ([201, 412] if i % 2 else [201, 201]), statuses
            running = owner(ENTRIES, params=active)
            assert running["total"] == 1
            url = path(running["items"][0]["id"])
            tag = match(twin, url)
            edits = compete(pool, lambda: owner.send(url, {"comment": "one"}, None, "PATCH", tag),
                            lambda: twin.send(url, {"comment": "two"}, None, "PATCH", tag))
            assert sorted(r.status_code for r in edits) == [200, 412]
            results = compete(pool, lambda: owner.send(STOP, code=None, method="POST"),
                              lambda: twin.send(STOP, code=None, method="POST"))
            assert sorted(r.status_code for r in results) == [200, 404]
            assert not ids(twin(ENTRIES, params=active))
    print("PASS 12 two-process races, forced overlap, same-revision writers and single stop")


def revoked(db, owner, member, name, uid, project, task):
    hidden = member.add(ENTRIES, task_id=task, comment=MARKER)
    previous = match(member, path(hidden))
    visible = member.add("/projects", title="Personal")
    undo = f"/projects/{project}/users/{name}"
    owner(undo, code=204, method="DELETE")
    before = records(db)
    member(path(hidden), code=403)
    member(path(hidden), dict(project_id=visible, comment="move"), 403, "PUT")
    member(path(hidden), dict(project_id=visible, task_id=0), 403, "PATCH")
    member(path(hidden), code=403, method="DELETE")
    member(STOP, code=404, method="POST")
    member(ENTRIES, {"project_id": project}, 403)
    member(ENTRIES, {"project_id": visible}, 412, headers=previous)
    assert hidden not in ids(member(ENTRIES)) and before == records(db)
    with Peer(member.base + "/v2/ws") as feed:
        feed.listen(member.token, *EVENTS)
        entry = member(ENTRIES, {"project_id": visible}, 201, headers={"If-None-Match": "*"})
        event(feed, "created", entry["id"], uid)
        assert feed.receive(.25) is None
        assert owner(path(hidden))["end_time"] and member(STOP, method="POST")["id"] == entry["id"]
    print("PASS ACL loss hides old entries, denies stop and relocation, permits silent atomic switch")


def inherited(db, owner, member, twin, name, uid):
    team = owner.add("/teams", name="Work group")
    owner(f"/teams/{team}/members", {"username": name}, 201)
    parent = owner.add("/projects", title="Parent")
    owner(f"/projects/{parent}/teams", dict(team_id=team, permission=0), 201)
    child = owner.add("/projects", title="Inherited", parent_project_id=parent)
    payload = dict(project_id=child, **SPAN)
    previous = member(ENTRIES, payload, 201)
    before = records(db)
    with ThreadPoolExecutor(max_workers=2) as pool:
        with hold_project(db, child) as lock:
            jobs = [pool.submit(member.send, ENTRIES, payload, None),
                    pool.submit(twin.send, path(previous["id"]), {"comment": "new"}, None, "PATCH")]
            wait_for_pair(db, lock, jobs)
            sql(db, f"DELETE FROM team_members WHERE user_id={uid} AND team_id={team}")
        status = [job.result().status_code for job in jobs]
        assert status == [403, 403], status
    assert before == records(db) and not ids(member(f"/projects/{child}" + ENTRIES))
    print("PASS inherited project access checked after lock wait, two denied writes and unchanged rows")


def cleanup(db, owner, member, name):
    origin, task = setup(owner)
    destination = owner.add("/projects", title="New project")
    owner(f"/projects/{origin}/users", dict(username=name, permission=0), 201)
    moved = owner.add(ENTRIES, **SPAN, task_id=task)
    direct = owner.add(ENTRIES, **SPAN, project_id=destination)
    assert ids(member(f"/projects/{origin}" + ENTRIES)) == [moved]
    owner(f"/tasks/{task}", {"project_id": destination}, method="PATCH")
    assert not ids(member(f"/projects/{origin}" + ENTRIES))
    assert moved not in ids(member(ENTRIES))
    member(path(moved), code=403)
    assert ids(owner(f"/projects/{destination}" + ENTRIES)) == [moved, direct]
    ticking = owner.add(ENTRIES, task_id=task, comment=MARKER)
    owner(f"/tasks/{task}", code=204, method="DELETE")
    owner(path(moved), code=404)
    before = records(db)
    owner(STOP, code=404, method="POST")
    assert before == records(db)
    current = owner.add(ENTRIES, project_id=origin)
    assert owner(STOP, method="POST")["id"] == current
    assert sql(db, f"SELECT end_time IS NOT NULL FROM time_entries WHERE id={ticking}") == "t"
    assert ids(owner(f"/projects/{destination}" + ENTRIES)) == [direct]
    owner(f"/projects/{destination}", code=204, method="DELETE")
    assert not ids(owner(f"/projects/{destination}" + ENTRIES))
    owner(path(direct), code=403)
    assert sql(db, f"SELECT count(*) FROM time_entries WHERE id IN ({moved},{direct})") == "2"
    print("PASS task move changes visibility, soft and project deletion hide retained history")


def historical(db, owner, uid, project):
    retained = int(sql(db, f"""INSERT INTO time_entries (project_id,user_id,start_time,end_time,created,updated)
        VALUES ({project},{uid},'2020-03-08 02:05:11','2020-03-08 02:25:11',now(),now()) RETURNING id"""))
    entry = owner(path(retained))
    assert entry["comment"] == "" and entry["task_id"] == 0 and entry["start_time"] == "2020-03-08T02:05:11Z"
    assert owner(path(retained), dict(comment="confirmed"), method="PATCH")["start_time"] == entry["start_time"]
    future = int(sql(db, f"""INSERT INTO time_entries (project_id,user_id,start_time,created,updated)
        VALUES ({project},{uid},now()+interval '1 day',now(),now()) RETURNING id"""))
    owner(STOP, code=400, method="POST")
    owner(ENTRIES, {"project_id": project}, 400)
    assert owner(path(future), {"start_time": FROM}, method="PATCH")["end_time"] is None
    duplicate = int(sql(db, f"""INSERT INTO time_entries (project_id,user_id,start_time,created,updated)
        VALUES ({project},{uid},now(),now(),now()) RETURNING id"""))
    before = records(db)
    owner(STOP, code=409, method="POST")
    owner(ENTRIES, {"project_id": project}, 409)
    assert before == records(db)
    owner(path(duplicate), code=204, method="DELETE")
    assert owner(STOP, method="POST")["id"] == future
    print("PASS .81 nullable targets and comments, explicit correction of future clocks and duplicate active rows")
    return retained


def exercise(db, store):
    with candidate(db, store, SERVICE_ENABLEREGISTRATION="true") as first, \
            candidate(db, store, MODULES="time_tracking") as second:
        base, peer = first + "/api", second + "/api"
        discovery(base, peer)
        (uid, own), (other, reader), (_, third) = [user(base) for _ in range(3)]
        owner, member, outsider = [Api(base, login(base, person)[0]) for person in (own, reader, third)]
        project, task = setup(owner)
        owner(f"/projects/{project}/users", dict(username=reader["username"], permission=0), 201)
        first_id = manual(db, owner, member, uid, other, project, task)
        filters(owner, project, task, uid, first_id)
        invalid(db, owner, project, task, first_id)
        authorization(db, owner, outsider, project, task, first_id)
        timer(db, owner, member, uid, other, project, task)
        contention(db, owner, Api(peer, owner.token), uid, project)
        revoked(db, owner, member, reader["username"], other, project, task)
        inherited(db, owner, member, Api(peer, member.token), reader["username"], other)
        cleanup(db, owner, member, reader["username"])
        row = historical(db, owner, uid, project)
        before = records(db)
    with old(db, store) as original:
        original_api = Api(original, owner.token)
        original_api(path(row), code=404)
        original_api(STOP, code=404, method="POST")
        assert "time_entries_count" not in original_api(f"/tasks/{task}?expand=time_entries_count")
    with candidate(db, store, MODULES="none") as disabled:
        Api(disabled + "/api", owner.token)(path(row), code=404)
    with candidate(db, store) as restarted:
        current = Api(restarted + "/api", owner.token)
        assert current(path(row))["comment"] == "confirmed"
        assert current(path(first_id))["comment"] == MARKER
        assert records(db) == before
    print("PASS .81 isolated downgrade, module disablement and reactivation preserve all time rows")


def browser(db, store):
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve()
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    evidence = Path(os.environ["TIME_EVIDENCE"]).resolve()
    assert web.is_relative_to(folder) and (web / ".vite/manifest.json").is_file()
    assert evidence.is_relative_to(folder)
    def site(**modules):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            listen = "127.0.0.1:" + str(sock.getsockname()[1])
        return candidate(db, store, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true",
                         SERVICE_INTERFACE=listen, SERVICE_PUBLICURL="http://" + listen + "/", **modules)

    with site() as enabled, site(MODULES="none") as disabled:
        env = {k: os.environ[k] for k in ("PATH", "HOME", "PLAYWRIGHT_BROWSERS_PATH") if k in os.environ}
        env.update(LAB_ORIGIN=enabled, LAB_DISABLED=disabled, TIME_EVIDENCE=str(evidence))
        with (ROOT / "tools/rewrite/time/browser.mjs").open() as source:
            sp.run(["node", "--input-type=module"], cwd=ROOT / "web", stdin=source,
                   env=env, check=True, timeout=225)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", action="store_true", help="test the Svelte UI with local Chromium")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        store = root / "files"
        store.mkdir()
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        if sql(db, "SELECT to_regprocedure('astering_realtime_signal()') IS NULL") == "t":
            sql(db, (ROOT / "server/migrations/0004_realtime.up.sql").read_text())
        if args.browser:
            browser(db, store)
        else:
            exercise(db, store)


if __name__ == "__main__":
    main()
