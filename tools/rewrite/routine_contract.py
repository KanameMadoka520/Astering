"""Private .81 → Rust → .81 checks for routine history and repeating Kanban tasks."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zoneinfo import ZoneInfo

from automation_contract import login
from filters_contract import fields
from record_contention import compete
from restore import database, dump, new, old, restore, verify_lab
from teams_contract import OWNER, READER, EDITOR, OTHER, Side
from traffic_http import sql

JSON_PATCH = {"Content-Type": "application/json-patch+json"}
MERGE = {"Content-Type": "application/merge-patch+json"}


def reset_hour(zone):
    # Keep the short cross-version run away from a live period boundary.
    return (datetime.now(ZoneInfo(zone)).hour + 12) % 24


CFG = dict(enabled=True, timezone="UTC", reset_hour=reset_hour("UTC"), target=3, unit="毫升")
MAX = 9_007_199_254_740_991
UNITS = ("次", "a\u0300", "⭐️", "👩‍⚕️", "\ue000", "\U000e0061", "\u061c",
         "\u202e", "\u0378", "\U000f0000", "\x1b", "a'b", "\u00a0")


def patch(api, path, body, who=OWNER, status=200):
    return api(path, who, status, method="PATCH", data=body,
               headers=JSON_PATCH if isinstance(body, list) else MERGE)


def change(name, value, op="replace"):
    return {"op": op, "path": "/" + name, "value": value}


def month(path, date):
    return f"{path}/history?year={date[:4]}&month={date[5:7]}"


def day(row):
    return {"date": row["date"], "revision": row["revision"]}


def set_config(api, path, config, actor=OWNER):
    rev = api(path).json()["revision"]
    task = api(path, actor, method="PUT", data={**config, "revision": rev}).json()
    current = task["routine"]
    assert current["task_id"] == task["id"] == int(path.split("/")[2])
    assert current["revision"] == rev + 1 and not task["done"]
    return current


def task(api, project, **values):
    tid = api.create(project + "/tasks", {"title": "周期记录", **values})
    return f"/tasks/{tid}"


def project(api):
    root = api("/projects/9").json()
    p = api("/projects", code=201, data={"title": "任务周期", "parent_project_id": 9}).json()
    path = "/projects/" + str(p["id"])
    view = next(v for v in p["views"] if v["view_kind"] == "kanban")
    other = next(v for v in root["views"] if v["view_kind"] == "kanban")
    listing = next(v["id"] for v in p["views"] if v["view_kind"] == "list")
    buckets = api(f"{path}/views/{view['id']}/buckets").json()["items"]
    middle = next(b["id"] for b in buckets if b["id"] not in (view["default_bucket_id"], view["done_bucket_id"]))
    return path, view, middle, other, listing


def snapshot(db, path):
    # Compare row versions, including history, timestamps and placements.
    tid = int(path.split("/")[2])
    tables = ["task_routines", "task_routine_checkins", "task_routine_progress", "task_buckets", "task_reminders"]
    checks = [f"(SELECT xmin::text FROM tasks WHERE id={tid})"]
    checks += [f"(SELECT array_agg(row(xmin::text,ctid) ORDER BY ctid) FROM {t} WHERE task_id={tid})"
               for t in tables]
    return sql(db, "SELECT " + ",".join(checks))


def calendar(api, root):
    path = task(api, root) + "/routine"
    assert not api(path).json()["enabled"]
    zone = "UTC" if datetime.now(ZoneInfo("Asia/Shanghai")).hour == 23 else "Asia/Shanghai"
    daily = set_config(api, path, {"enabled": True, "timezone": zone})
    actor = api("/user", EDITOR).json()["id"]
    key = daily["schedule_key"]
    data = {"date": daily["date"], "completed": True}
    done = api(path + "/check-in", EDITOR, data=data).json()["routine"]
    assert done["completed_by_id"] == actor and done["completed_period"]
    assert api(path + "/check-in", data=data).json()["routine"]["completed_at"] == done["completed_at"]
    # Replacing from a GET payload must use the route and never accept forged
    # computed progress, owner or schedule identity.
    echoed = dict(api(path).json(), task_id=1, completed_by_id=1, current_amount=777, schedule_key="forged")
    again = set_config(api, path, echoed)
    assert again["schedule_key"] == key and again["completed_by_id"] == actor and again["current_amount"] == 1
    config = dict(CFG, period="weekly", week_start=1, reset_minute=15, timezone="Pacific/Kiritimati",
                  reset_hour=reset_hour("Pacific/Kiritimati"))
    weekly = set_config(api, path, config)
    assert not weekly["completed_period"] and weekly["current_amount"] == 0
    assert datetime.fromisoformat(weekly["date"]).weekday() == 0
    for field in ("period_start_at", "next_reset_at"):
        wall = datetime.fromisoformat(weekly[field]).astimezone(ZoneInfo(config["timezone"]))
        assert (wall.weekday(), wall.hour, wall.minute) == (0, config["reset_hour"], 15)
    payload = {**day(weekly), "amount": 2}
    partial = api(path + "/progress", data=payload).json()["routine"]
    assert partial["current_amount"] == 2 and not partial["completed_period"]
    month_hour = reset_hour("America/New_York")
    monthly = set_config(api, path, dict(CFG, period="monthly", month_day=31,
                                        timezone="America/New_York", reset_hour=month_hour))
    for field in ("period_start_at", "next_reset_at"):
        wall = datetime.fromisoformat(monthly[field]).astimezone(ZoneInfo("America/New_York"))
        assert (wall + timedelta(days=1)).day == 1 and wall.hour == month_hour
    assert monthly["current_amount"] == 0
    monthly = api(path + "/progress", EDITOR, data={**day(monthly), "amount": 4}).json()["routine"]
    paused = patch(api, path, {"paused": True}).json()["routine"]
    assert paused["paused"] and paused["current_amount"] == 4
    api(path + "/check-in", code=400, data={**day(paused), "completed": False})
    restored = set_config(api, path, config)
    assert restored["current_amount"] == 2 and restored["schedule_key"] == weekly["schedule_key"]
    assert not restored["completed_period"] and not restored["paused"]
    print("PASS daily, weekly and month-end windows, full PUT echo, pause and retained history")
    return path, done, restored, monthly


def verify_calendar(api, record):
    path, daily, weekly, monthly = record
    current = api(path, READER).json()
    for field in ("schedule_key", "timezone", "date", "current_amount", "revision", "period", "unit"):
        assert current[field] == weekly[field]
    for state, group in [(daily, "items"), (weekly, "periods"), (monthly, "periods")]:
        result = api(month(path, state["date"]), READER).json()
        assert result["total_checkins"] == 2
        item = next(i for i in result[group] if i["timezone"] == state["timezone"])
        assert state["date"] == item["date"] and item["completed_by_id"] == state["completed_by_id"]
        if group == "periods":
            assert state["schedule_key"] == item["schedule_key"] and state["current_amount"] == item["amount"]
            assert (item["completed_at"] is not None) == state["completed_period"]


def identities(api, root):
    path = task(api, root) + "/routine"
    expected = {}
    for amount, unit in enumerate(UNITS, 3):
        row = set_config(api, path, dict(CFG, unit=unit))
        assert not row["current_amount"] and row["unit"] == unit
        saved = api(path + "/progress", EDITOR, data={**day(row), "amount": amount}).json()["routine"]
        assert saved["completed_period"] and saved["current_amount"] == amount
        expected[unit] = (saved["schedule_key"], amount, saved["completed_by_id"])
    assert len({key for key, _, _ in expected.values()}) == len(UNITS)
    return path, expected


def verify_identities(api, saved):
    path, expected = saved
    for unit in reversed(UNITS):
        row = set_config(api, path, dict(CFG, unit=unit))
        assert (row["schedule_key"], row["current_amount"], row["completed_by_id"]) == expected[unit]
    result = api(month(path, row["date"])).json()
    assert result["total_checkins"] == len(UNITS) == len(result["periods"])
    assert {r["unit"]: (r["schedule_key"], r["amount"], r["completed_by_id"])
            for r in result["periods"]} == expected
    print("PASS restored all 13 Unicode schedule identities, amounts and original authors")


def invalid(api, db, path, view, other, listing):
    base = path + "/routine"
    policy = path + "/repeat-buckets/" + str(view["id"])
    row = set_config(api, base, CFG)
    before = snapshot(db, path)
    for endpoint in (base, month(base, row["date"])):
        reply = api(endpoint, headers={"If-None-Match": "*"})
        assert "no-store" in reply.headers["Cache-Control"] and "ETag" not in reply.headers
    for q in ("", "year=2020&month=", "year=x&month=1", "year=2020&month=-1",
              "year=1969&month=1", "year=9999&month=12", "year=2024&month=13"):
        api(base + "/history?" + q, code=422)
    assert api(base + "/history?year=2024&month=2&month=3").json()["month"] == 2
    checks = {"completed": True, **day(row)}
    progress = {"amount": 2, **day(row)}
    cfg = dict(CFG, revision=row["revision"])
    mode = {"repeat_return_mode": "keep"}
    for route, verb, data in [(base, "PUT", cfg), (base + "/check-in", "POST", checks),
                              (base + "/progress", "POST", progress), (policy, "PUT", mode)]:
        for bad in ([*data.values()], {**data, "user_id": 3}):
            api(route, code=422, method=verb, data=bad)
    for add in ({"timezone": "Moon/Lab"}, {"target": -1}, {"target": MAX + 1}, {"unit": "星" * 41},
                {"reset_hour": 24}, {"reset_minute": 60}, {"week_start": 7}, {"month_day": 32}):
        api(base, code=422, method="PUT", data={**cfg, **add})
    for amount in (-1, MAX + 1, "2", 1.5):
        api(base + "/progress", code=422, data={**progress, "amount": amount})
    for stale in (dict(checks, date="2000-02-31"), dict(checks, revision=0),
                  {"date": row["date"], "completed": True}):
        assert api(base + "/check-in", code=409, data=stale).json()["code"] == 20002
    for invalid_id in (0, -1):
        for suffix in ("/routine", "/routine/history?year=2024&month=3"):
            api(f"/tasks/{invalid_id}" + suffix, code=422)
        api(path + f"/repeat-buckets/{invalid_id}", code=422)
    for target in (view["done_bucket_id"], 0, other["default_bucket_id"]):
        err = api(policy, code=422, method="PUT",
                  data={"repeat_return_mode": "bucket", "repeat_return_bucket_id": target})
        assert err.json()["code"] == 2002
    for v, code in ((other["id"], 403), (listing, 422), (999999999, 404)):
        route = path + f"/repeat-buckets/{v}"
        api(route, code=code)
        api(route, code=code, method="PUT", data=mode)
    for endpoint in (base, policy):
        patch(api, endpoint, [change("target" if endpoint == base else "repeat_return_mode",
                                     2 if endpoint == base else "keep"), change("unknown", 1)], status=422)
    assert before == snapshot(db, path)
    print("PASS malformed commands, stale periods, invalid views, history params and unchanged row versions")


def grants(api, db, root, view):
    path = task(api, root)
    base = path + "/routine"
    policy = path + "/repeat-buckets/" + str(view["id"])
    row = set_config(api, base, CFG)
    history = month(base, row["date"])
    private_id = api.create("/filters", fields(f"id = {row['task_id']}"))
    private = api("/projects/" + str(-1 - private_id)).json()
    board = next(v for v in private["views"] if v["view_kind"] == "kanban")
    filtered = path + "/repeat-buckets/" + str(board["id"])
    assert api(filtered).json()["repeat_return_mode"] == "default"
    assert patch(api, filtered, {"repeat_return_mode": "keep"}).json()["repeat_return_mode"] == "keep"
    assert api(policy).json()["repeat_return_mode"] == "default"
    for actor in (READER, EDITOR, OTHER):
        api(filtered, actor, 403)
        api(filtered, actor, 403, method="PUT", data={"repeat_return_mode": "default"})
    read = ["routine", "routine_history", "repeat_buckets"]
    write = ["routine_update", "routine_check_in", "routine_progress", "repeat_buckets_update"]
    keys, links = [], []
    for level in (0, 1):
        share = api(root + "/shares", code=201, data={"permission": level, "name": "临时访问"}).json()
        token = api("/shares/" + share["hash"] + "/auth", None, data={}).json()["token"]
        api.headers["link" + str(level)] = "Bearer " + token
        links.append(share["id"])
        key = api("/tokens", code=201, data={
            "title": "Synthetic routine scope", "permissions": {"tasks": read + (write if level else [])},
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()
        api.headers["key" + str(level)] = "Bearer " + key["token"]
        keys.append(key["id"])
    for actor in ("link0", "link1"):
        assert api(filtered, actor, 412).json()["code"] == 11002
        api("/tasks/" + str(api.create("/projects/9/tasks", {"title": "父项目"})) + "/routine", actor, 403)
    writes = [(base, "PUT", dict(CFG, revision=1, paused=True)), (base, "PATCH", {"paused": True}),
              (base + "/check-in", "POST", {**day(row), "completed": True}),
              (base + "/progress", "POST", {**day(row), "amount": 5}),
              (policy, "PUT", {"repeat_return_mode": "keep"}), (policy, "PATCH", {"repeat_return_mode": "keep"})]
    before = snapshot(db, path)
    for actor in (None, OTHER, READER, "link0", "key0", EDITOR, "link1", "key1"):
        for route in (base, history, policy):
            api(route, actor, 401 if actor is None else 403 if actor == OTHER else 200)
        if actor in (EDITOR, "link1", "key1"):
            continue
        for route, verb, data in writes:
            status = 401 if actor in (None, "key0") else 403
            if verb == "PATCH":
                patch(api, route, data, actor, status)
            else:
                api(route, actor, status, method=verb, data=data)
    assert before == snapshot(db, path)
    assert api(filtered, "key0").json()["repeat_return_mode"] == "keep"
    first = api(base + "/check-in", "link1", data={**day(row), "completed": True}).json()["routine"]
    assert first["completed_by_id"] == -links[1] and first["current_amount"] == CFG["target"]
    api(base + "/progress", "link1", data={**day(row), "amount": 7})
    updated = api(base + "/progress", "key1", data={**day(row), "amount": 9}).json()["routine"]
    assert updated["completed_by_id"] == -links[1] and updated["completed_at"] == first["completed_at"]
    hist = api(history, "link0").json()["periods"]
    assert len(hist) == 1 and hist[0]["amount"] == 9 and hist[0]["updated_by_id"] == api("/user").json()["id"]
    api(policy, "link1", method="PUT", data={"repeat_return_mode": "keep"})
    assert patch(api, policy, {"repeat_return_mode": "default"}, "key1").json()["repeat_return_mode"] == "default"
    row = patch(api, base, {"paused": True}, "link1").json()["routine"]
    assert row["paused"] and row["revision"] == 2
    assert set_config(api, base, CFG, "key1")["current_amount"] == 9
    for level in (0, 1):
        api(root + "/shares/" + str(links[level]), code=204, method="DELETE")
        api("/tokens/" + str(keys[level]), code=204, method="DELETE")
    before = snapshot(db, path)
    for actor in ("link0", "link1", "key0", "key1"):
        # Both generations revoke immediately. Rust's shared link extractor
        # reports invalid link state (400) while .81 reports a stale token (401).
        status = 400 if not api.legacy and actor.startswith("link") else 401
        api(base, actor, status)
        api(history, actor, status)
        api(base + "/progress", actor, status, data={**day(row), "revision": 3, "amount": 0})
        api(policy, actor, status, method="PUT", data={"repeat_return_mode": "keep"})
    assert before == snapshot(db, path)
    assert api(history).json()["periods"][0]["completed_by_id"] == -links[1]
    api("/filters/" + str(private_id), code=204, method="DELETE")
    api(filtered, code=404)
    print("PASS project and saved-filter visibility, anonymous, reader, editor, scoped tokens and revoked links")
    return base, history, -links[1]


def repeat(api, db, root, view, middle):
    path = task(api, root, repeat_mode=1, bucket_id=middle, due_date="2028-01-31T12:00:00Z",
                reminders=[dict(relative_to="due_date", relative_period=-600)])
    base = path + "/routine"
    api(base, code=400, method="PUT", data=dict(CFG, revision=0))
    policy = path + "/repeat-buckets/" + str(view["id"])
    initial = api(policy, READER).json()
    assert initial["repeat_return_mode"] == "default"
    updates = [change("repeat_return_mode", "default", "test"), change("repeat_return_mode", "keep")]
    assert patch(api, policy, updates, EDITOR).json()["repeat_return_mode"] == "keep"
    before = snapshot(db, path)
    patch(api, policy, updates, EDITOR, 422 if api.legacy else 409)
    patch(api, policy, {"repeat_return_mode": "keep"}, status=304)
    assert before == snapshot(db, path)
    # A PUT echo cannot transfer ownership or change the current lane.
    destination = view["default_bucket_id"]
    forged = dict(initial, task_id=1, project_view_id=1, repeat_return_mode="bucket",
                  repeat_return_bucket_id=destination)
    result = api(policy, method="PUT", data=forged).json()
    assert result["task_id"] == initial["task_id"] and result["project_view_id"] == view["id"]
    def lane():
        return int(sql(db, f"""SELECT bucket_id FROM task_buckets
            WHERE task_id={initial['task_id']} AND project_view_id={view['id']}"""))
    assert lane() == middle
    moved = patch(api, path, [change("done", True)], EDITOR).json()
    assert not moved["done"] and lane() == destination
    assert datetime.fromisoformat(moved["due_date"]) == datetime(2028, 2, 29, 12, tzinfo=timezone.utc)
    assert datetime.fromisoformat(moved["reminders"][0]["reminder"]) == datetime(2028, 2, 29, 11, 50, tzinfo=timezone.utc)
    print("PASS manual lane policy, stale compare, repeater completion and leap-day relative reminder")
    return policy, destination


def reread(api, records):
    calendar_record, units, access_record, repeat_record = records
    verify_calendar(api, calendar_record)
    verify_identities(api, units)
    base, history, author = access_record
    assert api(base, READER).json()["current_amount"] == 9
    assert api(history, EDITOR).json()["periods"][0]["completed_by_id"] == author
    policy, destination = repeat_record
    p = api(policy, EDITOR).json()
    assert p["repeat_return_mode"] == "bucket" and p["repeat_return_bucket_id"] == destination
    print("PASS cross-version calendar, history, original link author and saved return destination")


def exercise(api, db):
    root, view, middle, other, listing = project(api)
    records = calendar(api, root)
    verify_calendar(api, records)
    units = identities(api, root)
    invalid(api, db, task(api, root), view, other, listing)
    access_record = grants(api, db, root, view)
    repeat_record = repeat(api, db, root, view, middle)
    return records, units, access_record, repeat_record


@contextmanager
def reject_commit(db, path):
    # Fail after the domain updates, exactly when the private transaction
    # commits. Scope the trigger to the disposable fixture's single task.
    tid = int(path.split("/")[2])
    sql(db, f"""CREATE FUNCTION reject_routine() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$;
             CREATE CONSTRAINT TRIGGER reject_routine AFTER UPDATE ON tasks
             DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.id={tid})
             EXECUTE FUNCTION reject_routine()""")
    try:
        yield
    finally:
        sql(db, "DROP TRIGGER reject_routine ON tasks; DROP FUNCTION reject_routine()")


def rollback(api, db, root, view):
    path = task(api, root)
    base = path + "/routine"
    policy = path + "/repeat-buckets/" + str(view["id"])
    row = set_config(api, base, CFG)
    progress = {"amount": 2, **day(row)}
    api(base + "/progress", data=progress)
    before = snapshot(db, path)
    with reject_commit(db, path):
        for endpoint, verb, data in [
            (base, "PUT", dict(CFG, revision=1, target=4)),
            (base, "PATCH", {"paused": True}),
            (base + "/check-in", "POST", {**day(row), "completed": True}),
            (base + "/progress", "POST", {**day(row), "amount": 4}),
            (policy, "PUT", {"repeat_return_mode": "keep"}),
            (policy, "PATCH", {"repeat_return_mode": "keep"}),
        ]:
            if verb == "PATCH":
                patch(api, endpoint, data, status=500)
            else:
                api(endpoint, code=500, method=verb, data=data)
            assert snapshot(db, path) == before
    assert api(base).json()["current_amount"] == 2 and not api(base).json()["paused"]
    assert api(policy).json()["repeat_return_mode"] == "default"
    assert api(month(base, row["date"])).json()["total_checkins"] == 0
    assert api(base + "/check-in", data={**day(row), "completed": True}).json()["routine"]["completed_period"]
    print("PASS six late commit failures retained row versions, partial progress and lane policy")


def contend(api, peer, db):
    root, view, middle, _, _ = project(api)
    path = task(api, root)
    base = path + "/routine"
    policy = path + "/repeat-buckets/" + str(view["id"])
    row = set_config(api, base, CFG)

    def revise(side, actor, value):
        return side(base, actor, None, method="PUT", data=dict(CFG, revision=1, target=value))

    def lane(side, actor, destination):
        edits = [change("repeat_return_mode", "default", "test"),
                 change("repeat_return_mode", "bucket"), change("repeat_return_bucket_id", destination)]
        return patch(side, policy, edits, actor, None)

    with ThreadPoolExecutor(2) as pool:
        a, b = compete(pool, lambda: revise(api, OWNER, 7), lambda: revise(peer, EDITOR, 9))
        assert sorted([a.status_code, b.status_code]) == [200, 409]
        row = api(base).json()
        assert row["revision"] == 2 and row["target"] == (7 if a.status_code == 200 else 9)
        assert not row["completed_period"]
        body = {**day(row), "completed": True}
        a, b = compete(pool, lambda: api(base + "/check-in", EDITOR, data=body),
                       lambda: peer(base + "/check-in", data=body))
        for key in ("completed_by_id", "completed_at", "current_amount"):
            assert a.json()["routine"][key] == b.json()["routine"][key]
        before = snapshot(db, path)
        api(base + "/check-in", data=body)
        assert before == snapshot(db, path)
        changed = peer(base + "/progress", data={**day(row), "amount": MAX}).json()["routine"]
        assert changed["current_amount"] == MAX and changed["completed_by_id"] == a.json()["routine"]["completed_by_id"]
        a, b = compete(pool, lambda: lane(api, OWNER, middle),
                       lambda: lane(peer, EDITOR, view["default_bucket_id"]))
        assert sorted([a.status_code, b.status_code]) == [200, 409]
        expected = middle if a.status_code == 200 else view["default_bucket_id"]
        assert peer(policy).json()["repeat_return_bucket_id"] == expected
    h = api(month(base, row["date"])).json()
    assert h["total_checkins"] == h["current_streak"] == h["longest_streak"] == 1
    assert len(h["periods"]) == 1 and h["periods"][0]["amount"] == MAX
    undone = api(base + "/check-in", data=dict(body, completed=False)).json()
    assert not undone["done"] and not undone["routine"]["current_amount"]
    h = peer(month(base, row["date"])).json()
    assert h["total_checkins"] == 0 and h["periods"][0]["completed_at"] is None
    print("PASS two-process compare-and-set, simultaneous check-ins, max-safe progress and undo")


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
        with old(db, files) as url:
            legacy = login(url, True)
            first = exercise(legacy, db)
            project_path, view, *_ = project(legacy)
            rollback(legacy, db, project_path, view)
        with new(db, files) as url, new(db, files) as peer_url:
            api = login(url)
            reread(api, first)
            second = exercise(api, db)
            project_path, view, *_ = project(api)
            rollback(api, db, project_path, view)
            contend(api, Side(peer_url, api.headers, False), db)
        with old(db, files) as url:
            legacy = login(url, True)
            reread(legacy, first)
            reread(legacy, second)
            print("PASS .81 rollback, both generations' records remain usable")


if __name__ == "__main__":
    main()
