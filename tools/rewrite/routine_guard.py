"""Two independent HTTP processes must never undo a teammate's new check-in."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from automation_contract import login
from record_contention import compete
from restore import database, dump, new, old, restore, verify_lab
from routine_contract import day, month, project, set_config, snapshot, task
from teams_contract import OWNER, EDITOR, READER, OTHER, Side


def command(row, complete):
    return {
        **day(row),
        "completed": complete,
        "expected_current_amount": row["current_amount"],
        "expected_completed_at": row["completed_at"],
    }


def exercise(api, peer, db):
    assert api("/info", None).json()["routine_check_in_guards"] is True
    root, *_ = project(api)
    path = task(api, root)
    base = path + "/routine"
    endpoint = base + "/check-in"
    zone = "Asia/Shanghai" if datetime.now(timezone.utc).hour == 23 else "UTC"
    row = set_config(api, base, dict(enabled=True, timezone=zone))
    start = command(row, True)
    assert start["expected_completed_at"] == "0001-01-01T00:00:00Z"
    assert start["expected_current_amount"] == 0
    before = snapshot(db, path)
    for partial in ("expected_completed_at", "expected_current_amount", "revision"):
        api(endpoint, OWNER, 422, data={k: v for k, v in start.items() if k != partial})
    for value in (None, -1, 0.1, True, 2**53):
        api(endpoint, OWNER, 422, data=dict(start, expected_current_amount=value))
    api(endpoint, OWNER, 422, data=dict(start, expected_completed_at="later"))
    api(endpoint, None, 401, data=start)
    api(endpoint, READER, 403, data=start)
    peer(endpoint, OTHER, 403, data=start)
    assert before == snapshot(db, path)

    with ThreadPoolExecutor(2) as pool:
        a, b = compete(
            pool,
            lambda: api(endpoint, OWNER, None, data=start),
            lambda: peer(endpoint, EDITOR, None, data=start),
        )
        assert sorted([a.status_code, b.status_code]) == [200, 409]
        success, other = (a, EDITOR) if a.status_code == 200 else (b, OWNER)
        done = success.json()["routine"]
        undo = command(done, False)
        assert done["completed_period"] and done["current_amount"] == 1
        assert done["completed_by_id"] != api("/user", other).json()["id"]
    assert not api(endpoint, data=undo).json()["routine"]["completed_period"]
    peer(endpoint, other, 409, data=undo)
    redone = peer(endpoint, other, data=start).json()["routine"]
    assert redone["completed_at"] != done["completed_at"]
    assert redone["completed_by_id"] == peer("/user", other).json()["id"]
    before = snapshot(db, path)
    assert api(endpoint, OWNER, 409, data=undo).json()["code"] == 20002
    assert before == snapshot(db, path)
    assert api(base, READER).json()["completed_by_id"] == redone["completed_by_id"]
    before_increment = command(redone, False)
    amount = peer(base + "/progress", other, data={**day(row), "amount": 4}).json()["routine"]
    assert amount["completed_at"] == redone["completed_at"] and amount["current_amount"] == 4
    before = snapshot(db, path)
    api(endpoint, OWNER, 409, data=before_increment)
    assert snapshot(db, path) == before
    h = api(month(base, row["date"])).json()
    assert h["total_checkins"] == 1 and h["periods"][0]["amount"] == 4
    print("PASS one winner, repeated undo refused, replacement saved, later quantities protected")
    return base, amount["completed_by_id"]


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        pg, files = root / "archive", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        with new(db, files) as url, new(db, files) as second:
            api = login(url)
            base, author = exercise(api, Side(second, api.headers, False), db)
        with old(db, files) as previous:
            check = login(previous, True)
            assert "routine_check_in_guards" not in check("/info", None).json()
            old_row = check(base).json()
            assert old_row["current_amount"] == 4 and old_row["completed_by_id"] == author
            print("PASS .81 keeps the replacement check-in and current quantity")


if __name__ == "__main__":
    main()
