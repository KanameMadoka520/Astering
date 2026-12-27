"""Private .81 clone, Rust only, synthetic accounts and a loopback SMTP sink."""
import argparse
from collections import Counter
from dataclasses import dataclass, field
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlencode

from identity_contract import call, login, user
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate, request, sql

SITE = "Asia/Shanghai"
BAD = ("Local", "Europe/Uzhhorod", "Europe/Zaporizhzhia", "Unknown/Zone")
ZONES = ("UTC", "Europe/Uzhgorod", SITE, None, "", *BAD, "Factory")
OPTIONS = dict(SERVICE_TIMEZONE=SITE, SERVICE_ENABLEREGISTRATION="true",
               SERVICE_BCRYPTROUNDS="4", RATELIMIT_NOAUTHLIMIT="100")
SNAPSHOT = "/v2/client/notifications/snapshot"
GENERAL = "/v2/user/settings/general"
FILTER = "due_date >= '2026-01-15' && due_date < '2026-01-16'"
TIMES = ("2026-01-14T17:00:00Z", "2026-01-14T23:00:00Z", "2026-01-15T17:00:00Z")
START = {"UTC": "2026-01-15T00:00:00Z", SITE: "2026-01-14T16:00:00Z",
         "Europe/Uzhgorod": "2026-01-14T22:00:00Z"}
OUTBOX = "astering_notification_outbox"
RECEIPTS = "astering_overdue_receipts"
relay = runpy.run_path(str(ROOT / "server/crates/app/src/notifications/mail/interop.py"))["relay"]


@dataclass
class Profile:
    uid: int
    login_name: str = field(repr=False)
    token: str = field(repr=False)
    pid: int
    tasks: list
    zone: str | None

    @property
    def effective(self):
        if self.zone=="Factory":
            return "UTC"
        return self.zone if self.zone in START else SITE

    @property
    def task_path(self):
        return f"/v2/projects/{self.pid}/tasks"


def fixture(db, host, zone, baseline):
    uid, account = user(host)
    token, _ = login(host, account)
    pid = call(host, "/v2/projects", token=token, code=201, data={"title": "Clock"}).json()["id"]
    tasks = [call(host, f"/v2/projects/{pid}/tasks", token=token, code=201,
                  data={"title": f"Boundary {i}", "due_date": due}).json()["id"]
             for i, due in enumerate(TIMES)]
    saved = call(host, "/v2/filters", token=token, code=201,
                 data={"title": "Civil day", "filters": {"filter": FILTER}}).json()["id"]
    assert zone in ZONES
    value = "NULL" if zone is None else f"'{zone}'"
    sql(db, f"UPDATE users SET timezone={value} WHERE id={uid}")
    profile = Profile(uid, account["username"], token, pid, tasks, zone)
    broken = baseline and zone in BAD
    virtual = -saved - 1
    rows = call(host, f"/v2/projects/{virtual}/tasks", token=token, code=422 if broken else 200)
    ics = request(host.removesuffix("/api"), f"/dav/projects/{virtual}/", 500 if broken else 200,
                  basic=(account["username"], account["password"]))
    if not broken:
        matched = {t["id"] for t in rows.json()["items"]}
        assert matched == set(expected(profile, profile.effective))
        assert ics.text.count("BEGIN:VTODO") == len(matched)
        for i, task in enumerate(tasks):
            assert (f"SUMMARY:Boundary {i}" in ics.text) == (task in matched)
    return profile


def expected(profile, zone):
    tasks = profile.tasks
    return {"UTC": tasks[2:], SITE: tasks[:2], "Europe/Uzhgorod": tasks[1:]}[zone]


def unchanged(db, profiles):
    ids = ",".join(str(p.uid) for p in profiles)
    rows = sql(db, f"SELECT id,coalesce(timezone,'<null>') FROM users WHERE id IN ({ids})")
    assert set(rows.splitlines()) == {f"{p.uid}|{p.zone if p.zone is not None else '<null>'}"
                                      for p in profiles}


def day(host, p, override=None, broken=False):
    task_args = {"filter": FILTER}
    calendar = {"from": "2026-01-15", "to": "2026-01-16", "project_id": p.pid}
    if override is not None:
        task_args["filter_timezone"] = calendar["timezone"] = override
    tasks = call(host, p.task_path + "?" + urlencode(task_args), token=p.token,
                 code=422 if broken else 200)
    days = call(host, "/v2/tasks/calendar?" + urlencode(calendar), token=p.token,
                code=400 if broken else 200)
    if not broken:
        zone = "UTC" if override=="Factory" else override or p.effective
        assert [x["id"] for x in tasks.json()["items"]] == expected(p, zone)
        assert [x["id"] for x in days.json()["items"]] == expected(p, zone)
        assert days.json()["timezone"] == zone and days.json()["days"][0]["start_at"] == START[zone]


def inspect(host, p, baseline):
    broken = baseline and p.zone in BAD
    assert [t["id"] for t in call(host, p.task_path, token=p.token).json()["items"]] == p.tasks
    assert call(host, GENERAL, token=p.token).json()["timezone"] == (p.zone or SITE)
    day(host, p, broken=broken)
    day(host, p, override="UTC" if p.effective != "UTC" else SITE)
    if p.zone=="Factory":
        day(host, p, override="Factory")
    day(host, p, override=p.zone if p.zone in BAD else "Local", broken=True)
    snap = call(host, SNAPSHOT, token=p.token, code=422 if broken else 200)
    cfg = call(host, f"/v2/tasks/{p.tasks[0]}/routine", token=p.token, code=422 if broken else 200)
    if not broken:
        assert snap.json()["timezone"] == cfg.json()["timezone"] == p.effective
        assert {t["id"] for t in snap.json()["tasks"]} == set(p.tasks)
        assert not cfg.json()["enabled"]


def wait(db, condition):
    until = time.monotonic() + 15
    while time.monotonic() < until:
        if sql(db, "SELECT " + condition) == "t":
            return
        time.sleep(.2)
    raise RuntimeError("Timed out waiting for isolated worker")


def reminder_counts(db, tasks):
    rows = sql(db, f"""SELECT (notification->'task'->>'id')::bigint FROM notifications
        WHERE name='task.reminder' AND (notification->'task'->>'id')::bigint IN ({tasks})""")
    return Counter(map(int, rows.splitlines()))


def mail(db, files, profiles, baseline):
    # Use an independently calculated PostgreSQL wall clock for each recipient.
    ids = ",".join(str(p.uid) for p in profiles)
    tasks = ",".join(str(p.tasks[0]) for p in profiles)
    valid = [p for p in profiles if not baseline or p.zone not in BAD]
    sql(db, f"""UPDATE users SET overdue_tasks_reminders_enabled=false;
        UPDATE users SET email_reminders_enabled=true,overdue_tasks_reminders_enabled=true,
          overdue_tasks_reminders_time=to_char(timezone(
            CASE WHEN timezone IN ('UTC','Europe/Uzhgorod','Factory') THEN timezone ELSE '{SITE}' END,
            now()-interval '1 minute'),'HH24:MI') WHERE id IN ({ids});
        INSERT INTO task_reminders(task_id,reminder,created)
          SELECT id,timezone('UTC',now())-interval '20 seconds',now() FROM tasks WHERE id IN ({tasks});
        UPDATE astering_reminder_state SET through_at=timezone('UTC',now())-interval '40 seconds';
        UPDATE astering_overdue_state SET through_at=date_trunc('minute',timezone('UTC',now()))-interval '3 minutes'""")
    flags = dict(NOTIFICATION_MAIL_CAPTURE="1", JOBS_OVERDUE="1", JOBS_REMINDERS="1")
    with candidate(db, files, **OPTIONS, **flags):
        wait(db, f"count(*)={len(valid)} FROM {RECEIPTS} WHERE processed")
        wait(db, f"count(*)={len(profiles)+len(valid)} FROM {OUTBOX}")
    assert reminder_counts(db, tasks) == Counter(p.tasks[0] for p in profiles)
    rows = sql(db, f"SELECT user_id FROM {OUTBOX} WHERE notification_id IS NULL")
    assert Counter(map(int, rows.splitlines())) == Counter(p.uid for p in valid)
    # A replay of the same UTC window must not enqueue duplicate deliveries.
    sql(db, """UPDATE astering_reminder_state SET through_at=through_at-interval '2 minutes';
        UPDATE astering_overdue_state SET through_at=through_at-interval '3 minutes'""")
    with candidate(db, files, **OPTIONS, **flags):
        wait(db, "through_at>timezone('UTC',now())-interval '15 seconds' FROM astering_reminder_state")
        wait(db, "through_at>=date_trunc('minute',timezone('UTC',now()))-interval '1 minute' FROM astering_overdue_state")
    assert reminder_counts(db, tasks) == Counter(p.tasks[0] for p in profiles)
    assert int(sql(db, f"SELECT count(*) FROM {OUTBOX}")) == len(profiles) + len(valid)
    with relay([(p.uid, {"username": p.login_name}) for p in profiles]) as smtp:
        with candidate(db, files, **OPTIONS, JOBS_NOTIFICATION_MAIL="1", MAILER_ENABLED="true",
                       MAILER_HOST="127.0.0.1", MAILER_PORT=str(smtp.server_address[1]),
                       MAILER_AUTHTYPE="none", MAILER_FROMEMAIL="sender@example.test"):
            wait(db, f"count(*)=0 FROM {OUTBOX}")
        expected = {p.login_name + "@example.test": p for p in valid}
        received = Counter()
        while not smtp.queue.empty():
            recipient, body = smtp.queue.get_nowait()
            assert recipient in expected
            p = expected[recipient]
            assert "· " + p.effective in body and f"/tasks/{p.tasks[0]}" in body
            received[recipient, f"/tasks/{p.tasks[2]}" in body] += 1
        assert received == Counter((address, digest) for address in expected for digest in (True, False))
    print("PASS inbox", len(profiles), "SMTP reminders", len(valid), "digests", len(valid),
          "no duplicates after replay")


def routine(db, files, owner, other, baseline):
    # A standalone alarm in another project and two active routines share
    # one scanner transaction. Compute the trigger independently of wall time.
    broken, good = owner.tasks[1:]
    absolute = other.tasks[1]
    tasks = f"{broken},{good},{absolute}"
    path = f"/v2/tasks/{broken}/routine"
    cursor = "SELECT through_at FROM astering_reminder_state"
    history = f"SELECT row_to_json(t) FROM task_routine_checkins t WHERE task_id={broken}"
    sql(db, f"""INSERT INTO task_routines(task_id,enabled,timezone,created,updated,
                     revision,reset_hour,reset_minute,paused)
        SELECT n,true,CASE WHEN n={broken} THEN 'Local' ELSE 'UTC' END,now(),now(),3,
            extract(hour FROM timezone('UTC',now())+interval '2 hours')::integer,
            extract(minute FROM timezone('UTC',now()))::integer,false
        FROM unnest(ARRAY[{broken},{good}]) AS k(n);
        INSERT INTO task_routine_checkins(task_id,local_date,timezone,completed_at,completed_by_id)
            VALUES({broken},date '2024-01-15','Local',timestamp '2024-01-15 01:00',{owner.uid});
        INSERT INTO task_reminders(task_id,reminder,created,relative_to,relative_period)
            SELECT n,timestamp '0001-01-01',now(),'routine_period_end',-7220
            FROM unnest(ARRAY[{broken},{good}]) AS k(n);
        INSERT INTO task_reminders(task_id,reminder,created)
            VALUES({absolute},date_trunc('minute',timezone('UTC',now()))-interval '22 seconds',now());
        UPDATE astering_reminder_state SET through_at=date_trunc('minute',timezone('UTC',now()))-interval '40 seconds'""")
    before = sql(db, cursor)
    original = sql(db, history)
    today = sql(db, "SELECT timezone('UTC',now())::date")
    with candidate(db, files, **OPTIONS, JOBS_REMINDERS="1") as base:
        host = base + "/api"
        reply = call(host, owner.task_path, token=owner.token, code=422 if baseline else 200)
        snap = call(host, SNAPSHOT, token=owner.token, code=422 if baseline else 200)
        if not baseline:
            rows = {r["id"]: r for r in reply.json()["items"]}
            assert set(rows) == set(owner.tasks) and "routine" not in rows[broken]
            assert rows[good]["routine"]["timezone"] == "UTC"
            assert rows[broken]["reminders"][0]["reminder"] == "0001-01-01T00:00:00Z"
            assert not any(r["task_id"] == broken for r in snap.json()["reminders"])
        call(host, path, token=owner.token, code=422)
        for action, fields in (("check-in", {"completed": True}), ("progress", {"amount": 1})):
            call(host, path + "/" + action, token=owner.token, code=422,
                 data={"date": today, "revision": 3, **fields})
        call(host, path, token=owner.token, method="PATCH", code=422, data={"timezone": "Wrong/Zone"})
        if baseline:
            time.sleep(2)
            assert sql(db, cursor) == before and not reminder_counts(db, tasks)
        else:
            wait(db, "through_at>timezone('UTC',now())-interval '15 seconds' FROM astering_reminder_state")
            assert reminder_counts(db, tasks) == Counter([good, absolute])
            call(host, path, token=owner.token, method="PATCH", code=409,
                 data={"timezone": "UTC", "revision": 2})
            call(host, path, token=other.token, method="PATCH", code=403, data={"timezone": "UTC"})
        assert sql(db, f"SELECT timezone,revision FROM task_routines WHERE task_id={broken}") == "Local|3"
        call(host, path, token=owner.token, method="PATCH", code=422 if baseline else 200,
             data={"timezone": "UTC"})
        if not baseline:
            result = call(host, path, token=owner.token).json()
            assert result["revision"] == 4 and result["timezone"] == "UTC"
            assert result["current_amount"] == 0 and not result["completed_period"]
    assert sql(db, history) == original
    assert sql(db, f"SELECT count(*) FROM task_routine_progress WHERE task_id={broken}") == "0"
    if baseline:
        # Positive control for the stalled cursor, on this private copy only.
        sql(db, f"UPDATE task_routines SET timezone='UTC' WHERE task_id={broken}")
        with candidate(db, files, **OPTIONS, JOBS_REMINDERS="1"):
            wait(db, "through_at>timezone('UTC',now())-interval '15 seconds' FROM astering_reminder_state")
        assert reminder_counts(db, tasks) == Counter([good, absolute, broken])
        print("REPRO gate60 Local routine blocked both other alarms until a direct SQL correction")
    else:
        assert reminder_counts(db, tasks) == Counter([good, absolute])
        print("PASS invalid routine isolated, absolute and valid routine delivered once, "
              "no invented period, stale and unauthorized repair rejected, original history preserved")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reproduce-gate60", action="store_true")
    baseline = parser.parse_args().reproduce_gate60
    if baseline and os.environ.get("ASTERING_TEST_PROFILE") != "gate60":
        parser.error("Use --reproduce-gate60 with the original gate60 build only")
    os.umask(0o077)
    verify_lab()
    with database("c") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        for migration in ("0001_reminders", "0005_notification_mail"):
            sql(db, (ROOT / f"server/migrations/{migration}.up.sql").read_text())
        files = root / "files"
        files.mkdir()
        with candidate(db, files, **OPTIONS) as base:
            host = base + "/api"
            profiles = [fixture(db, host, zone, baseline) for zone in ZONES if not baseline or zone!="Factory"]
            for p in profiles:
                inspect(host, p, baseline)
            unchanged(db, profiles)
            if baseline:
                print("REPRO gate60 stale profiles filter/snapshot/routine 422, calendar 400, CalDAV 500")
            else:
                print("PASS ten stored zones, filter/calendar task IDs and UTC bounds, CalDAV, snapshot, "
                      "new routine defaults, overrides and strict explicit validation")
        mail(db, files, profiles, baseline)
        unchanged(db, profiles)
        routine(db, files, profiles[0], profiles[2], baseline)
        unchanged(db, profiles)
        print("PASS raw profile zones unchanged")


if __name__ == "__main__":
    main()
