"""Private push controls and durable revisions. Only local blocked test destinations."""
from concurrent.futures import ThreadPoolExecutor
import os
import secrets
from tempfile import TemporaryDirectory
import time
from pathlib import Path

from identity_contract import login, user
from record_contention import compete
from restore import ROOT, database, dump, new, old, restore, verify_lab
from roundtrip import clients
from teams_contract import Side, OWNER, READER, OTHER, EDITOR, NAMES
from traffic_http import candidate, sql

PUSH = "/user/push/bark"
TEST = PUSH + "/test"
LOCAL = "https://127.0.0.1:1"
NEXT = "https://127.0.0.1:2"
DEFAULT = dict(enabled=False, scope="reminders", level="passive", language="en",
               preview=False, revision=0, server_url=LOCAL)


def api(base, legacy):
    _, *sessions = clients(base)
    headers = {n: s.headers["Authorization"] for n, s in zip(NAMES, sessions, strict=True)}
    for session in sessions:
        session.close()
    return Side(base, headers, legacy)


def status(side, actor=OWNER):
    reply = side(PUSH, actor)
    assert "no-store" in reply.headers["Cache-Control"]
    assert "device_key" not in reply.text
    return reply.json()


def save(side, actor, data, expected, *private):
    response = side(PUSH, actor, expected, method="POST", data=data)
    assert all(value not in response.text for value in private)
    if expected == 201:
        assert "device_key" not in response.text and "no-store" in response.headers["Cache-Control"]
        state = response.json()
        assert state["settings"]["revision"] == (data.get("revision") or 0) + 1
        return state


def manual(side, actor, expected, *private):
    response = side(TEST, actor, expected, method="POST")
    assert all(value not in response.text for value in private)
    if expected == 201:
        assert "device_key" not in response.text and "no-store" in response.headers["Cache-Control"]
        receipt = response.json()["deliveries"][0]
        assert receipt["status"] == "failed" and receipt["notification_id"] == 0
        assert receipt["error"] == "NETWORK_ERROR" and receipt["attempts"] == 1


def validation(side, actor):
    assert status(side, actor)["settings"]["revision"] == 0
    data = DEFAULT.copy()
    del data["revision"]
    save(side, actor, data, 201)
    save(side, actor, dict(DEFAULT, revision=None), 409)
    for field in ("server_url", "scope", "level", "language", "preview", "enabled", "device_key", "has_key"):
        for missing in (True, False):
            revision = status(side, actor)["settings"]["revision"]
            data = dict(DEFAULT, revision=revision)
            if missing:
                data.pop(field, None)
            else:
                data[field] = None
            expected = 400 if field in ("server_url", "scope", "level", "language") else 201
            save(side, actor, data, expected)
    before = status(side, actor)
    revision = before["settings"]["revision"]
    assert not before["settings"]["has_key"] and not before["settings"]["enabled"]
    for change in (dict(revision=-1), dict(scope="private"), dict(level="urgent"), dict(language="de"),
                   dict(preview=1), dict(has_key="yes"), dict(device_key="x"*301), dict(extra=1)):
        save(side, actor, {**DEFAULT, "revision": revision, **change}, 422)
    save(side, actor, ["array"], 422)
    for value in (LOCAL + "/push", "http://127.0.0.1:1", LOCAL + "/../out", LOCAL + "?q=1"):
        save(side, actor, dict(DEFAULT, server_url=value, revision=revision), 400)
        save(side, actor, dict(DEFAULT, server_url=value, revision=0), 409)
    save(side, actor, dict(DEFAULT, has_key=True, enabled=True, revision=revision), 400)
    manual(side, actor, 400)
    assert status(side, actor) == before
    print("PASS 325 326 327 omitted and null fields, strict schema, revision priority and no phantom key")


def record(files, uid):
    return files / ".tcymc-bark" / f"{uid}.enc"


def race(side, peer, actor):
    before = status(side, actor)
    revision = before["settings"]["revision"]
    assert revision == status(peer, actor)["settings"]["revision"]
    keys = [secrets.token_hex(18) for _ in range(2)]
    proposals = [dict(DEFAULT, device_key=key, revision=revision, server_url=server)
                 for key, server in zip(keys, (LOCAL, NEXT))]
    with ThreadPoolExecutor(2) as pool:
        a, b = compete(pool, lambda: side(PUSH, actor, None, data=proposals[0]),
                       lambda: peer(PUSH, actor, None, data=proposals[1]))
        assert sorted([a.status_code, b.status_code]) == [201, 409]
        assert all(key not in response.text for key in keys for response in (a, b))
        selected = status(side, actor)
        assert selected == status(peer, actor)
        assert selected["settings"]["revision"] == revision+1 and selected["settings"]["has_key"]
        assert selected["settings"]["server_url"] == proposals[int(b.status_code == 201)]["server_url"]
        first, second = compete(pool, lambda: side(TEST, actor, None, method="POST"),
                                lambda: peer(TEST, actor, None, method="POST"))
        assert sorted([first.status_code, second.status_code]) == [201, 409]
        assert all(key not in result.text for key in keys for result in (first, second))
        deliveries = status(peer, actor)["deliveries"]
        assert len(deliveries) == 1 and deliveries[0]["attempts"] == 1
        assert deliveries[0]["notification_id"] == 0 and deliveries[0]["error"] == "NETWORK_ERROR"
    print("PASS 326 327 two processes, one successful save and one manual test receipt")
    return status(side, actor)["settings"]


def repair(side, path, key):
    before = path.read_bytes()
    state = status(side, EDITOR)
    assert state["settings"]["has_key"] and state["settings"]["revision"] == 1
    assert not state["settings"]["server_url"] and not state["endpoint"]
    manual(side, EDITOR, 400, key)
    for value in (key, "%" + format(ord(key[0]), "x") + key[1:], "nested%2F" + key):
        data = dict(DEFAULT, server_url=LOCAL+"/"+value+"/", revision=1)
        save(side, EDITOR, data, 400, key)
        save(side, EDITOR, dict(data, device_key=secrets.token_hex(12)), 400, key)
    assert path.read_bytes() == before and not status(side, EDITOR)["deliveries"]
    # Replacing a malformed address does not silently forward the previous key.
    save(side, EDITOR, dict(DEFAULT, enabled=True, revision=1), 400, key)
    fixed = save(side, EDITOR, dict(DEFAULT, revision=1), 201, key)
    assert not fixed["settings"]["has_key"] and fixed["endpoint"] == LOCAL + "/push"
    # Partial overlap with a legitimate relay prefix must not trigger the guard.
    sample = "route"
    valid = dict(DEFAULT, server_url=LOCAL + "/route-name/hub///", device_key=sample, revision=2)
    fixed = save(side, EDITOR, valid, 201)
    assert fixed["endpoint"] == LOCAL + "/route-name/hub/push"
    assert save(side, EDITOR, dict(valid, revision=3, device_key=None), 201)["settings"]["has_key"]
    for url in (LOCAL + "/route", LOCAL + "/enhanced/route/trailing"):
        save(side, EDITOR, dict(DEFAULT, server_url=url, revision=4), 400)
    print("PASS 325 326 327 legacy key-bearing path is masked, blocked, preserved and explicitly repairable")


def wait_for(check):
    for _ in range(75):
        if check():
            return
        time.sleep(.2)
    raise AssertionError("private push queue did not reach expected state")


def worker(db, files):
    key = secrets.token_hex(16)
    with new(db, files, enable_registration=True) as host:
        uid, details = user(host)
        bearer, _ = login(host, details)
        side = api(host, False)
        side.headers["retiring"] = "Bearer " + bearer
        owner = int(sql(db, "SELECT id FROM users WHERE username='visitor'"))
        for name in ("retiring", OTHER):
            settings = dict(DEFAULT, device_key=key, enabled=True)
            save(side, name, settings, 201, key)
    private = record(files, uid)
    before = private.read_bytes()
    assert key.encode() not in before
    sql(db, f"""UPDATE users SET deletion_scheduled_at=now()+interval '1 hour' WHERE id={uid};
              INSERT INTO notifications(notifiable_id,name,notification,project_id,created)
              SELECT id,'ai.automation','{{"kind":"reminder","message":"no-echo"}}',0,now()
              FROM users WHERE id IN ({owner},{uid})""")
    with new(db, files, bark_queue=True) as node, new(db, files, bark_queue=True) as node2:
        first, second = Side(node, side.headers, False), Side(node2, side.headers, False)
        def pending():
            log = status(first, OTHER)["deliveries"]
            return len(log) == 1 and log[0].get("error") == "NETWORK_ERROR"
        wait_for(pending)
        receipt = status(second, OTHER)["deliveries"][0]
        assert receipt["attempts"] == 1 and receipt["status"] == "pending"
        assert not status(second, "retiring")["deliveries"] and private.read_bytes() == before
        save(first, OTHER, dict(DEFAULT, revision=1, server_url=NEXT, enabled=True), 400, key)
        updated = save(second, OTHER, dict(DEFAULT, revision=1, server_url=NEXT), 201, key)
        assert updated["deliveries"][0]["status"] == "skipped" and not updated["settings"]["has_key"]
        assert status(first, OTHER) == updated
    print("PASS 325 326 two queue workers reserve once, skip retiring owner and invalidate pending on switch")

    body = (ROOT / "server/migrations/0002_account_cleanup.up.sql").read_text()
    sql(db, "BEGIN;"+body+" COMMIT;")
    assert sql(db, f"""SELECT count(*) FROM users WHERE id<>{uid} AND
                   deletion_scheduled_at>timestamp '0001-01-01'""") == "0"
    sql(db, f"UPDATE users SET deletion_scheduled_at=now()-interval '1 minute' WHERE id={uid}")
    intact = record(files, owner).read_bytes()
    with candidate(db, files, JOBS_ACCOUNT_EXPIRY="1", JOBS_BARK="1") as current:
        wait_for(lambda: not private.exists() and sql(db, f"""SELECT NOT EXISTS(SELECT FROM users WHERE id={uid})
                  AND NOT EXISTS(SELECT FROM astering_account_cleanup WHERE owner_id={uid})""") == "t")
        final = Side(current+"/api", side.headers, False)
        final(PUSH, "retiring", 401)
        save(final, "retiring", dict(DEFAULT, revision=1), 401)
        manual(final, "retiring", 401)
    assert not private.exists() and record(files, owner).read_bytes() == intact
    print("PASS 325 326 327 expiry removes only the retired push record, invalid sessions cannot recreate it")


def run(db, files):
    marker = secrets.token_hex(16)
    key = secrets.token_hex(18)
    uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    editor = int(sql(db, "SELECT id FROM users WHERE username='editor'"))
    with old(db, files) as go:
        side = api(go, True)
        validation(side, OWNER)
        revision = status(side)["settings"]["revision"]
        data = dict(DEFAULT, revision=revision, device_key=key, server_url=LOCAL+"/forward/")
        save(side, OWNER, data, 201, key)
        manual(side, OWNER, 201, key)
        shared = status(side)
        # Reproduce .81 storage of a pasted device URL without sending to
        # it. The only configured destination is a loopback literal.
        legacy = side(PUSH, EDITOR, 201, data=dict(DEFAULT, device_key=marker, server_url=LOCAL+"/"+marker))
        assert marker in legacy.text
    for account, secret in ((uid, key), (editor, marker)):
        file = record(files, account)
        assert file.is_file() and not file.is_symlink() and file.stat().st_mode & 0o077 == 0
        assert secret.encode() not in file.read_bytes()
    with new(db, files) as host, new(db, files) as node:
        side = api(host, False)
        peer = Side(node, side.headers, False)
        current = status(side)
        assert current["settings"] == shared["settings"]
        assert current["deliveries"][0]["notification_id"] == 0
        manual(side, OWNER, 409, key)
        valid = dict(current["settings"], preview=True, language="zh-CN", device_key=None)
        result = save(side, OWNER, valid, 201, key)
        assert result["settings"]["has_key"]
        print("PASS 325 326 327 old saved status and receipt survive restart, write-only key retained on same relay")
        validation(side, READER)
        repair(side, record(files, editor), marker)
        selected = race(side, peer, READER)
    with old(db, files) as go:
        side = api(go, True)
        assert status(side, READER)["settings"] == selected
        assert status(side)["settings"] == result["settings"]
        assert status(side, EDITOR)["endpoint"] == LOCAL+"/route-name/hub/push"
        print("PASS 325 326 rollback reader sees updated revisions and normalized relay paths")
    worker(db, files)


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("c") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        run(db, files)
