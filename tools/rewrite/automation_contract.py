"""Private .81 → Rust → restarted Rust → .81 checks for SDK-015 through SDK-022.

Only synthetic lab records. No model connection, network provider or external
notifications. Never run two clocks on the same book. The two Rust processes
are manual-only and must contend for the single scheduler lease.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from uuid import UUID

from record_contention import compete
from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients
from teams_contract import NAMES, OWNER, EDITOR, OTHER, READER, Side
from traffic_http import sql

BASE = "/ai/automations"
SPEC = dict(title="星轨 Alpha", prompt="私有提醒 · 校验行一\n行二", kind="reminder", enabled=False,
            timezone="Asia/Shanghai", schedule=dict(kind="daily", time="12:30"),
            notify_on_success=False, notify_on_failure=False)
OPTS = dict(mode="read", approval="review", allow_delete=False, project_id=0,
            connection_id="absent", max_rounds=16, max_operations=40, timeout_seconds=180,
            token_budget=0, mcp_server_ids=[], write_project_ids=[])
AGENT = dict(SPEC, kind="agent", title="离线", options=OPTS, notify_on_failure=True)
KEY = "manual-星轨-0001"


def login(base, legacy=False):
    _, *sessions = clients(base)
    headers = {n: s.headers["Authorization"] for n, s in zip(NAMES, sessions, strict=True)}
    for session in sessions:
        session.close()
    return Side(base, headers, legacy)


def eventually(predicate):
    end = time.monotonic() + 8
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        time.sleep(0.015)
    raise AssertionError("timed out waiting for durable automation state")


def create(api, spec=SPEC, actor=OWNER):
    plan = api(BASE, actor, 201, data=spec).json()
    assert plan["revision"] == 1 and not plan["last_status"] and plan["last_run_at"] is None
    assert str(UUID(plan["id"])) == plan["id"]
    return BASE + "/" + plan["id"]


def run(api, path, key, actor=OWNER):
    r = api(path + "/run", actor, 201, data={"request_id": key})
    assert "no-store" in r.headers["Cache-Control"]
    row = r.json()
    assert row["trigger"] == "manual" and "prompt" not in row and "request_id" not in row
    return row


def finish(api, path, receipt, delivery="sent", actor=OWNER):
    def done():
        row = api(path + "/runs/" + receipt, actor).json()
        return row if row["finished"] and row["notification_status"] == delivery else None
    return eventually(done)


def notice_count(db):
    return int(sql(db, "SELECT count(*) FROM notifications WHERE name='ai.automation'"))


def assert_notice(db, user, path, row, spec):
    body = sql(db, f"""SELECT notification FROM notifications
        WHERE name='ai.automation' AND notifiable_id={user} AND project_id=0
        AND notification::jsonb->>'run_id'='{UUID(row["id"])}'""")
    # json.loads also fails if more than one row matches this receipt.
    value = json.loads(body)
    assert value["automation_id"] == path.split("/")[-1] and value["run_id"] == row["id"]
    assert value["kind"] == spec["kind"] and value["title"] == spec["title"]
    assert value["status"] == row["status"] and value["conversation_id"] == ""
    if spec["kind"] == "reminder":
        assert value["message"] == spec["prompt"]
    else:
        assert spec["prompt"] not in value["message"]


def reject(api, path, status, detail, method="GET", data=None):
    r = api(path, code=status, method=method, data=data)
    assert r.json()["detail"] == detail and r.json()["status"] == status


def inputs(api, db, book, path, receipt):
    raw = book.read_bytes()
    before = notice_count(db)
    snapshot = api(BASE).json(), api(path + "/runs").json()
    schema = "validation failed"
    invalid = "automation_invalid"
    for endpoint in (BASE, path + "/runs"):
        for bad in ("page=-1", "page=0", "page=XX", "per_page=0"):
            reject(api, endpoint + "?" + bad, 422, schema)
        for query in ("page=&per_page=", "page=1&page=2&per_page=999&scope=unrelated"):
            page = api(endpoint + "?" + query).json()
            assert (page["page"], page["per_page"]) == (1, 50)
        assert not api(endpoint + "?page=1000000000").json()["items"]
    for prefix, key in [(BASE, path.split("/")[-1]), (path + "/runs", receipt)]:
        reject(api, prefix + "/bad-id", 422, schema)
        for alias in {key.upper(), key.replace("-", ""), "{" + key + "}"} - {key}:
            reject(api, prefix + "/" + alias, 404, "automation_not_found")
    for patch in (
        {"owner_id": 1}, {"title": ""}, {"title": "星" * 121}, {"prompt": "x" * 12001},
        {"timezone": ""}, {"kind": "other"}, {"options": []},
        {"schedule": ["daily", "", "12:30"]}, {"schedule": dict(kind="daily", time="1:30")},
        {"schedule": dict(kind="weekly", time="05:15", weekdays=[2, 2])},
        {"schedule": dict(kind="interval", interval_minutes=525601)},
        {"schedule": dict(kind="interval", time="", interval_minutes=5)},
        {"schedule": dict(kind="daily", time="05:15", unknown=True)},
        {"kind": "agent", "options": dict(OPTS, max_rounds=0)},
        {"kind": "agent", "options": dict(OPTS, tool_modules=[])},
        {"kind": "agent", "options": dict(OPTS, unknown=0)},
        *({"max_runtime_seconds": t} for t in (0, 59, 86401)),
    ):
        reject(api, BASE, 422, schema, "POST", {**SPEC, **patch})
        reject(api, path, 422, schema, "PUT", {**SPEC, **patch, "expected_revision": 1})
    for patch in ({"title": "   "}, {"prompt": "\t"}, {"timezone": "Moon/Lab"}, {"kind": "agent"},
                  {"kind": "agent", "options": dict(OPTS, allow_delete=True)},
                  {"schedule": dict(kind="once", at="2140-01-02 00:00:00Z")},
                  {"schedule": dict(kind="once", at="2140-01-02t00:00:00z")},
                  {"schedule": dict(kind="daily", time="24:01")},
                  {"enabled": True, "schedule": dict(kind="once", at="2001-01-02T00:00:00Z")}):
        reject(api, BASE, 400, invalid, "POST", {**SPEC, **patch})
    for req in (["bad-array"], {"request_id": "星星星"}, {"request_id": "a" * 81},
                {"request_id": "unexpected", "user_id": 42}):
        reject(api, path + "/run", 422, schema, "POST", req)
    reject(api, path + "/run", 400, invalid, "POST", {"request_id": "星" * 30})
    for req in ([1], {"expected_revision": 0}, {"expected_revision": 1, "user_id": 42}):
        reject(api, path, 422, schema, "DELETE", req)
    # .81 falls through to zero values for omitted keys. Both reject.
    code, error = (409, "automation_changed") if api.legacy else (422, schema)
    reject(api, path, code, error, "PUT", SPEC)
    reject(api, path, code, error, "DELETE", {})
    code, error = (400, invalid) if api.legacy else (422, schema)
    reject(api, path + "/run", code, error, "POST", {})
    reject(api, path, 409, "automation_changed", "DELETE", {"expected_revision": 2})
    reject(api, path, 409, "automation_changed", "PUT", dict(SPEC, expected_revision=2))
    assert snapshot == (api(BASE).json(), api(path + "/runs").json())
    # .81 reconciles idle jobs by rewriting the encrypted book on run lookup.
    assert (api.legacy or raw == book.read_bytes()) and before == notice_count(db)
    print("PASS list/history paging, canonical IDs, invalid schedules, command shapes and stale revision")


def private(api, db, book, path, receipt):
    key = api("/tokens", code=201, data={
        "title": "Synthetic restricted API", "permissions": {"other": ["user"]},
        "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()
    scoped = {"Authorization": "Bearer " + key["token"]}
    api("/user", None, headers=scoped)
    raw = book.read_bytes()
    before = notice_count(db)
    operations = [
        ("GET", BASE, None), ("POST", BASE, SPEC), ("GET", path, None),
        ("PUT", path, dict(SPEC, expected_revision=1)), ("POST", path + "/run", {"request_id": KEY}),
        ("GET", path + "/runs", None), ("GET", path + "/runs/" + receipt, None),
        ("DELETE", path, {"expected_revision": 1}),
    ]
    for method, route, data in operations:
        for headers in (None, scoped):
            api(route, None, 401, headers=headers, method=method, data=data)
        if route == BASE:
            continue
        for who in (EDITOR, READER, OTHER):
            api(route, who, 404, method=method, data=data)
    for who in (EDITOR, READER, OTHER):
        assert not api(BASE, who).json()["items"]
    api("/tokens/" + str(key["id"]), code=204, method="DELETE")
    assert raw == book.read_bytes() and before == notice_count(db)
    print("PASS anonymous, working scoped credential and three foreign accounts, owner book untouched")


def recurrence(api, db):
    before = notice_count(db)
    now = datetime.now(timezone.utc)
    wall = (now + timedelta(hours=12)).strftime("%H:%M")
    for rule in (dict(kind="once", at="2140-01-02T03:04:05+08:00"),
                 dict(kind="interval", interval_minutes=1440), dict(kind="daily", time=wall),
                 dict(kind="weekdays", time=wall), dict(kind="weekly", time=wall, weekdays=[0, 3]),
                 dict(kind="monthly", day=31, time=wall), dict(kind="yearly", month=2, day=29, time=wall)):
        spec = dict(SPEC, enabled=True, timezone="UTC", schedule=rule, max_runtime_seconds=60)
        path = create(api, spec)
        plan = api(path).json()
        due = datetime.fromisoformat(plan["next_run"])
        assert plan["schedule"] == rule and plan["max_runtime_seconds"] == 60 and due > now
        kind = rule["kind"]
        if kind == "once":
            assert due == datetime.fromisoformat(rule["at"])
        elif kind == "interval":
            assert now <= due - timedelta(days=1) <= datetime.now(timezone.utc)
        else:
            assert due.strftime("%H:%M") == wall
            if kind == "weekdays":
                assert due.weekday() < 5
            elif kind == "weekly":
                assert due.isoweekday() % 7 in rule["weekdays"]
            elif kind == "monthly":
                assert due.day == 31
            elif kind == "yearly":
                assert (due.month, due.day) == (2, 29)
        edit = dict(spec, enabled=False, max_runtime_seconds=86400, expected_revision=1)
        paused = api(path, method="PUT", data=edit).json()
        assert paused["revision"] == 2 and paused["next_run"] is None and paused["max_runtime_seconds"] == 86400
        api(path, code=204, method="DELETE", data={"expected_revision": 2})
        api(path, code=404)
    assert notice_count(db) == before
    print("PASS seven schedule forms, UTC, offset, month-end and leap day, pause and deletion")


def prove(api, db, book, uid):
    before = notice_count(db)
    recurrence(api, db)
    path = create(api)
    assert api(path).json()["max_runtime_seconds"] == 3600
    assert api(path).json()["next_run"] is None
    with ThreadPoolExecutor(2) as pool:
        a, b = compete(pool, lambda: run(api, path, KEY), lambda: run(api, path, KEY))
    assert a["id"] == b["id"]
    row = finish(api, path, a["id"])
    assert row["status"] == "succeeded" and row["automation_revision"] == 1
    assert row["prompt_sha256"] == sha256(SPEC["prompt"].encode()).hexdigest()
    assert_notice(db, uid, path, row, SPEC)
    assert notice_count(db) == before + 1 and api(path + "/runs").json()["total"] == 1
    assert not any(term.encode() in book.read_bytes() for term in (KEY, SPEC["title"], SPEC["prompt"]))
    assert all("no-store" in api(route).headers["Cache-Control"] for route in
               (BASE, path, path + "/runs", path + "/runs/" + row["id"]))
    inputs(api, db, book, path, row["id"])
    private(api, db, book, path, row["id"])
    agent = create(api, AGENT)
    failed = finish(api, agent, run(api, agent, KEY)["id"])
    assert failed["status"] == "failed" and failed["error_code"] == "MODEL_NOT_CONFIGURED"
    assert failed["conversation_id"] == "" and failed["options"]["connection_id"] == "absent"
    assert_notice(db, uid, agent, failed, AGENT)
    assert notice_count(db) == before + 2
    assert not api("/ai/conversations").json()["items"]
    assert not sql(db, "SELECT 1 FROM sessions WHERE ip_address='internal'")
    print("PASS simultaneous manual retry, owner-only reminder, offline agent failure and SID cleanup")
    return path, row["id"]


def replay(api, db, path, receipt):
    before = notice_count(db)
    row = run(api, path, KEY)
    assert row["id"] == receipt and row["status"] == "succeeded"
    assert row["automation_revision"] == 1 and row["prompt_sha256"] == sha256(SPEC["prompt"].encode()).hexdigest()
    assert "manual_requests" not in api(path).json() and before == notice_count(db)


def contention(api, peer, db, uid, path, receipt):
    # The first Rust process already owns the scheduler lease from prove().
    reject(peer, path + "/run", 409, "automation_running_or_scheduler_busy",
           "POST", {"request_id": "peer-attempt"})
    before = notice_count(db)
    with ThreadPoolExecutor(2) as pool:
        def update(side, tag, rev):
            data = dict(SPEC, title="合并 " + tag, prompt="修订后的提醒", expected_revision=rev,
                        enabled=True, schedule=dict(kind="interval", interval_minutes=1440))
            return side(path, code=None, method="PUT", data=data)
        pair = compete(pool, lambda: update(api, "A", 1), lambda: update(peer, "B", 1))
        assert sorted(r.status_code for r in pair) == [200, 409]
        winner = next(r for r in pair if r.status_code == 200).json()
        seen = peer(path).json()
        assert winner["revision"] == seen["revision"] == 2 and winner["title"] == seen["title"]
        assert seen["next_run"] and seen["last_status"] == "succeeded"
        replay(api, db, path, receipt)
        row = finish(api, path, run(api, path, "revised-run")["id"])
        assert_notice(db, uid, path, row, seen)
        assert row["automation_revision"] == 2 and api(path).json()["next_run"] == seen["next_run"]
        assert row["prompt_sha256"] == sha256(seen["prompt"].encode()).hexdigest()
        assert notice_count(db) == before + 1 and api(path + "/runs").json()["total"] == 2
        assert api(path + "/runs?per_page=1&page=2").json()["items"][0]["id"] == receipt
        assert api(BASE + "?q=合并").json()["total"] == 1
        assert api(BASE + "?q=aLPHa").json()["total"] == 1
        path = create(api)
        edit, delete = compete(pool, lambda: update(peer, "race", 1),
                               lambda: api(path, code=None, method="DELETE", data={"expected_revision": 1}))
        assert (edit.status_code, delete.status_code) in {(200, 409), (404, 204)}
        if edit.status_code == 200:
            api(path, code=204, method="DELETE", data={"expected_revision": 2})
        peer(path, code=404)
    print("PASS single scheduler lease, two-process edit/edit and edit/delete, immutable execution snapshot")


def revoke(api, db, book, uid, path):
    raw = book.read_bytes()
    before = notice_count(db)
    # Force both requests past their initial authorization, still waiting at the
    # real per-owner flock. Match our private inode rather than timing a sleep.
    revoked = login(api.base)
    with ThreadPoolExecutor(2) as pool, book.with_name(".automations.lock").open("rb") as gate:
        fcntl.flock(gate, fcntl.LOCK_EX)
        st = os.fstat(gate.fileno())
        target = f"{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino} "
        try:
            calls = [pool.submit(revoked, path, code=None),
                     pool.submit(revoked, path, code=None, method="PUT", data=dict(SPEC, expected_revision=1))]
            eventually(lambda: sum("-> FLOCK" in line and target in line
                                    for line in Path("/proc/locks").read_text().splitlines()) >= 2)
            revoked("/logout", data={})
        finally:
            fcntl.flock(gate, fcntl.LOCK_UN)
        assert [f.result().status_code for f in calls] == [401, 401]
    revoked(path + "/run", code=401, data={"request_id": "revoked-key"})
    sql(db, f"UPDATE users SET deletion_scheduled_at=now()+interval '1 day' WHERE id={uid}")
    try:
        api(path + "/run", code=403, data={"request_id": "paused-account"})
        assert raw == book.read_bytes() and before == notice_count(db)
        assert api(path).json()["revision"] == 1
        # The owner may still manage a schedule while awaiting account deletion.
        api(path, method="PUT", data=dict(SPEC, enabled=False, expected_revision=1))
        api(path, code=204, method="DELETE", data={"expected_revision": 2})
    finally:
        sql(db, f"UPDATE users SET deletion_scheduled_at=NULL WHERE id={uid}")
    api(path, code=404)
    print("PASS SID revoked under file lock, pending deletion blocks claims but permits pause and removal")


@contextmanager
def fault(db, case):
    # No persistent migration. These trigger functions live only in this clone.
    assert case in {"insert", "commit", "revoke"}
    if case == "revoke":
        table = "sessions"
        clause = "WHEN (NEW.ip_address='internal')"
        action = """UPDATE users SET deletion_scheduled_at=now()+interval '1 day'
                    WHERE id=NEW.user_id; RETURN NEW;"""
    else:
        table = "notifications"
        clause = "WHEN (NEW.name='ai.automation')"
        action = "RAISE EXCEPTION 'synthetic delivery error';"
    timing = "CONSTRAINT TRIGGER fixture AFTER" if case == "commit" else "TRIGGER fixture BEFORE"
    deferred = "DEFERRABLE INITIALLY DEFERRED" if case == "commit" else ""
    sql(db, f"""CREATE FUNCTION automation_fixture() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN {action} END $$;
             CREATE {timing} INSERT ON {table} {deferred} FOR EACH ROW {clause}
             EXECUTE FUNCTION automation_fixture()""")
    try:
        yield
    finally:
        sql(db, f"DROP TRIGGER fixture ON {table}; DROP FUNCTION automation_fixture()")


def delivery(api, db):
    before = notice_count(db)
    results = []
    for case, state in (("insert", "failed"), ("commit", "unknown")):
        path = create(api)
        with fault(db, case):
            key = "notice-" + case
            row = finish(api, path, run(api, path, key)["id"], state)
        # A deferred trigger fails at commit. A lost commit reply and a failed
        # commit share the same conservative outcome, so check again on restart.
        results.append((path, key, row["id"], state))
        if case == "insert":
            assert row["status"] == "failed" and row["error_code"] == "NOTIFICATION_FAILED"
        else:
            assert row["status"] == "succeeded"
    assert notice_count(db) == before
    print("PASS rejected notification insert and uncertain commit, no duplicate delivery")
    return results


def orphan(api, db, uid):
    # Revoke background eligibility in the transaction that creates the
    # short-lived internal SID. This leaves an admitted receipt without a
    # terminal update and requires no process killing or archive manipulation.
    path = create(api, AGENT)
    before = notice_count(db)
    with fault(db, "revoke"):
        receipt = run(api, path, KEY)["id"]
        eventually(lambda: sql(db, f"""SELECT 1 FROM users WHERE id={uid}
            AND deletion_scheduled_at IS NOT NULL AND NOT EXISTS
            (SELECT 1 FROM sessions WHERE user_id={uid} AND ip_address='internal')"""))
    assert api(path + "/runs/" + receipt).json()["status"] == "running"
    assert notice_count(db) == before
    return path, receipt


def recovery(api, db, interrupted, deliveries):
    before = notice_count(db)
    path, receipt = interrupted
    row = run(api, path, KEY)
    assert row["id"] == receipt and row["status"] == "interrupted" and row["error_code"] == "INTERRUPTED"
    assert row["finished"] and api(path).json()["last_status"] == "interrupted"
    assert api(path + "/runs").json()["total"] == 1
    for route, key, row_id, state in deliveries:
        row = run(api, route, key)
        assert row["id"] == row_id and row["notification_status"] == state
        assert api(route + "/runs").json()["total"] == 1
    assert notice_count(db) == before
    print("PASS recovered abandoned manual claim and persisted failed/unknown states without replay")


def trim(api, db):
    before = notice_count(db)
    path = create(api)
    runs = []
    for i in range(51):
        receipt = run(api, path, f"trim-{i:04d}")["id"]
        finish(api, path, receipt)
        runs.append(receipt)
    assert len(set(runs)) == 51 and notice_count(db) == before + 51
    page = api(path + "/runs").json()
    assert page["total"] == 50 and [row["id"] for row in page["items"]] == runs[:0:-1]
    api(path + "/runs/" + runs[0], code=404)
    assert run(api, path, "trim-0001")["id"] == runs[1]
    expired(api, db, path)
    print("PASS 51 distinct manual claims, 50 receipts and durable expired-key refusal")
    return path


def expired(api, db, path):
    before = notice_count(db)
    reject(api, path + "/run", 409, "automation_run_receipt_expired", "POST", {"request_id": "trim-0000"})
    assert api(path + "/runs").json()["total"] == 50 and notice_count(db) == before


def check(db, files):
    uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    reader = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
    book = files / ".tcymc-ai" / "conversations" / str(uid) / ".automations.enc"
    counts = "SELECT count(*),sum(id),max(updated) FROM tasks"
    tasks = sql(db, counts)
    assert notice_count(db) == 0
    with old(db, files) as url:
        legacy = login(url, True)
        original = prove(legacy, db, book, uid)
    with new(db, files) as url, new(db, files) as peer_url:
        api = login(url)
        assert api(original[0]).json()["prompt"] == SPEC["prompt"]
        current = prove(api, db, book, uid)
        contention(api, Side(peer_url, api.headers, False), db, uid, *original)
        revoke(api, db, book, uid, create(api))
        # The same request ID on a different account and plan is independent.
        private_path = create(api, SPEC, READER)
        rid = run(api, private_path, KEY, READER)["id"]
        assert rid != current[1]
        assert_notice(db, reader, private_path, finish(api, private_path, rid, actor=READER), SPEC)
        api(private_path, code=404)
        deliveries = delivery(api, db)
        trimmed = trim(api, db)
        interrupted = orphan(api, db, uid)
    sql(db, f"UPDATE users SET deletion_scheduled_at=NULL WHERE id={uid}")
    with new(db, files) as url:
        api = login(url)
        recovery(api, db, interrupted, deliveries)
        expired(api, db, trimmed)
        replay(api, db, *current)
        replay(api, db, *original)
    with old(db, files) as url:
        api = login(url, True)
        recovery(api, db, interrupted, deliveries)
        expired(api, db, trimmed)
        replay(api, db, *current)
        replay(api, db, *original)
        assert run(api, private_path, KEY, READER)["id"] == rid
        before = notice_count(db)
        path, receipt = current
        api(path, code=204, method="DELETE", data={"expected_revision": 1})
        for route in (path, path + "/runs", path + "/runs/" + receipt):
            api(route, code=404)
        assert notice_count(db) == before == 57
    assert sql(db, counts) == tasks
    assert not sql(db, "SELECT 1 FROM sessions WHERE ip_address='internal'")
    print("PASS .81 rollback, receipt cleanup retained 57 notices, task counters unchanged, no internal SID")


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        check(db, files)


if __name__ == "__main__":
    main()
