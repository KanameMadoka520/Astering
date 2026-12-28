"""Negative comparison of a synthetic .81 site and Astering with native modules disabled."""
from collections import Counter
import argparse
import csv
from datetime import datetime, timedelta, timezone
import json
import subprocess as sp
import os
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory

import requests

from entry_contract import OPTIONS, baseline, call, exchange, issue, make_share, signup
from restore import ROOT, database, dump, lab, manifest, restore, verify_lab
from traffic_http import candidate, sql

ADMIN = set(range(1, 15))
TIME = {160, 243, *range(290, 297)}
IDS = ADMIN | TIME | {100}


def fixture(base, db):
    info = call(base, "/info")
    assert not info.get("enabled_pro_features")
    assert info["auth"]["local"]["registration_enabled"]
    account, peer = signup(), signup()

    def register(details):
        uid = call(base, "/register", 201, data=details)["id"]
        assert type(uid) is int and uid > 0
        return uid

    def login(details):
        return call(base, "/login", data={k: details[k] for k in ("username", "password")})["token"]

    uid, target = register(account), register(peer)
    owner, other = login(account), login(peer)
    assert not call(base, "/user", token=owner).get("is_admin")
    key = issue(base, owner, {"other": ["routes"]})
    stale = call(base, "/tokens", 201, token=owner,
                 data=dict(title="Removed", permissions={"other": ["routes"]},
                           expires_at=(datetime.now(timezone.utc) + timedelta(days=1)).isoformat()))
    call(base, "/tokens/" + str(stale["id"]), 204, token=owner, method="DELETE")
    marker = secrets.token_hex(18)
    pid = call(base, "/projects", 201, token=owner, data={"title": "Feature " + marker})["id"]
    task = call(base, f"/projects/{pid}/tasks", 201, token=owner, data={"title": marker})["id"]
    assert all(type(v) is int and v > 0 for v in (pid, task))
    project = f"/projects/{pid}"
    share = make_share(base, owner, project)
    guest = exchange(base, share)
    ended = login(account)
    call(base, "/logout", token=ended, data={})
    removed = make_share(base, owner, project)
    cancelled = exchange(base, removed)
    call(base, project + "/shares/" + str(removed["id"]), 204, token=owner, method="DELETE")
    # An inert synthetic legacy row exercises the same negative behavior after a migration.
    eid = int(sql(db, f"""INSERT INTO time_entries (task_id,user_id,comment,start_time,created,updated)
        VALUES ({task},{uid},'{marker}',now(),now(),now()) RETURNING id"""))
    actors = {"anonymous": None, "owner": owner, "other": other, "key": key, "guest": guest,
              "signed-out": ended, "revoked-link": cancelled, "revoked-key": stale["token"]}
    names = [account["username"], peer["username"], marker]
    return (pid, task, eid, target), actors, names


def cases(ids):
    pid, task, eid, target = ids
    with (ROOT / "docs/rewrite/PARITY.csv").open(encoding="utf-8-sig") as file:
        next(file)
        for key, _, method, path, *_ in csv.reader(file):
            number = int(key.split("-")[-1])
            if number in IDS:
                resource = 99999999 if number == 3 else pid if number == 6 else target if number in ADMIN else eid
                yield number, method, path.format(id=resource, project_id=pid, task_id=task)


def deny(base, method, path, actor, hidden, *, body=None, raw=None):
    headers = {"Origin": lab["ORIGIN"]}
    if actor:
        headers["Authorization"] = "Bearer " + actor
    if raw is not None:
        headers["Content-Type"] = "application/json"
    elif method == "PATCH":
        headers["Content-Type"] = "application/merge-patch+json"
    with requests.Session() as session:
        session.trust_env = False
        reply = session.request(method, base + "/v2" + path, headers=headers, json=body, data=raw,
                                timeout=12, allow_redirects=False)
    assert 400 <= reply.status_code < 500 and reply.status_code != 429, (method, path, reply.status_code)
    assert all(value not in reply.text for value in hidden)
    try:
        error = reply.json()
    except ValueError:
        error = {}
    return reply.status_code, error.get("code") if isinstance(error, dict) else None


def expected(number, role, legacy, malformed=False):
    if number == 100:
        return (400, None) if malformed else (404, 2005)
    if role in ("anonymous", "key", "revoked-key", "signed-out"):
        return 401, 11
    if not legacy and role in ("guest", "revoked-link"):
        if number in ADMIN:
            return 401, 11
        if role == "revoked-link":
            return 400, 13003
    return 404, None


def metadata(base, ids, actors):
    owner = actors["owner"]
    pid, task, _, _ = ids
    for target in ("/routes", "/mcp/info"):
        scopes = call(base, target, token=owner)
        if target == "/mcp/info":
            scopes = scopes["routes"]
        for group in (scopes, scopes.get("projects", {}), scopes.get("tasks", {})):
            assert "time_entries" not in group
        assert "admin" not in scopes
    one = call(base, f"/tasks/{task}?expand=time_entries_count", token=owner)
    items = call(base, f"/projects/{pid}/tasks?expand=time_entries_count", token=owner)["items"]
    assert items and all("time_entries_count" not in item for item in [one, *items])
    print("PASS private history absent from task expansions and scope discovery")


def no_changes(db, files, before):
    after = manifest(db, files)
    assert before == after, [key for key, value in before[1].items() if value != after[1].get(key)]
    print("PASS unchanged", before[0], "tables/sequences and", len(before[2]), "files")


def matrix(base, db, files, legacy):
    print("Checking", ".81" if legacy else "Rust")
    ids, actors, hidden = fixture(base, db)
    rows = list(cases(ids))
    assert len(rows) == 24 and {i for i, _, _ in rows} == IDS
    metadata(base, ids, actors)
    before = manifest(db, files)
    for name, actor in actors.items():
        statuses = Counter()
        for number, method, path in rows:
            body = None if method in ("DELETE", "GET") else {"token": "missing"} if number == 100 else {}
            result = deny(base, method, path, actor, hidden, body=body)
            assert result == expected(number, name, legacy), (name, number, result)
            statuses[result[0]] += 1
        print("PASS", name, dict(statuses))
    for role in ("owner", "anonymous"):
        for number, method, path in rows:
            raw = None
            if method == "GET":
                path += "?page=wrong"
            elif method == "DELETE":
                path = path.rsplit("/", 1)[0] + "/wrong"
            else:
                raw = b"{"
            result = deny(base, method, path, actors[role], hidden, raw=raw)
            assert result == expected(number, role, legacy, True), (role, number, result)
        print("PASS invalid identifiers, pagination and JSON", role)
    invitations(base, hidden)
    no_changes(db, files, before)


def invitations(base, hidden):
    for body in ({}, {"token": ""}, {"token": secrets.token_hex(16)}):
        assert deny(base, "POST", "/invite-links/check", None, hidden, body=body) == (404, 2005)
    form = dict(signup(), invite_token=secrets.token_hex(16))
    assert deny(base, "POST", "/register", None, hidden, body=form) == (404, 2005)
    print("PASS invalid invitations cannot fall back to ordinary registration")


def closed(base, db, files):
    assert not call(base, "/info")["auth"]["local"]["registration_enabled"]
    before = manifest(db, files)
    assert deny(base, "POST", "/register", None, [], body=signup())[0] == 404
    invitations(base, [])
    no_changes(db, files, before)


def http(db, files):
    with baseline(db, files) as base:
        matrix(base, db, files, True)
    with candidate(db, files, MODULES="none", SERVICE_ENABLEREGISTRATION="true", **OPTIONS) as host:
        matrix(host + "/api", db, files, False)
    with baseline(db, files, enabled=False) as base:
        closed(base, db, files)
    with candidate(db, files, MODULES="none", SERVICE_ENABLELINKSHARING="false", WEBHOOKS_ENABLED="false", **OPTIONS) as host:
        closed(host + "/api", db, files)
    print("PASS 24 unlicensed endpoints, 8 identities and 2 invalid-input sets per backend")


def browser(db, files):
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    assert web.is_relative_to(lab_dir) and (web / ".vite/manifest.json").is_file()
    output = Path(os.environ["GATES_EVIDENCE"]).resolve()
    assert output.is_relative_to(lab_dir)
    output.mkdir(mode=0o700, exist_ok=True)
    # Account preferences take precedence over navigator.language after login.
    accounts = {lang: dict(signup(), language=lang) for lang in ("en", "zh-CN")}

    def visit(front, ui, backend, service):
        status = call(backend, "/info")
        assert not status.get("enabled_pro_features")
        assert status["auth"]["local"]["registration_enabled"] is (service == "go")
        script = ROOT / "tools/rewrite/feature-gates/test.mjs"
        options = dict(front=front[:-4], ui=ui, backend=backend[:-4], service=service,
                       directory=str(output), accounts={
                           key: dict(name=row["username"], secret=row["password"])
                           for key, row in accounts.items()})
        # Send only disposable logins in memory, never via argv or logs.
        result = sp.run(["node", "--input-type=module", "-e", script.read_text()], cwd=ROOT / "web",
                        input=json.dumps(options), text=True, timeout=125)
        assert result.returncode == 0, (ui, service, result.returncode)

    with baseline(db, files) as legacy, database("c") as clone:
        for account in accounts.values():
            call(legacy, "/register", 201, data=account)
        # The two processes must not write to the same database or directory.
        archive = files.parent / "ui.dump"
        restore(clone, archive, dump(db, archive))
        archive.unlink()
        other = files.parent / "other"
        other.mkdir()
        with candidate(clone, other, MODULES="none", WEB_ROOT=str(web), **OPTIONS) as host:
            current = host + "/api"
            for front, ui in ((legacy, "vue"), (current, "svelte")):
                for backend, service in ((legacy, "go"), (current, "rust")):
                    visit(front, ui, backend, service)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("http", "browser"), default="http", nargs="?")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        (http if args.mode == "http" else browser)(db, files)


if __name__ == "__main__":
    main()
