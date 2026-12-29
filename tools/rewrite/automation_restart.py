"""Exercise abrupt and orderly exits at private automation write boundaries."""
import fcntl
import os
from pathlib import Path
import signal
import subprocess as sp
from tempfile import TemporaryDirectory

from automation_contract import AGENT, KEY, SPEC, assert_notice, create, eventually, login, notice_count, run
from restore import candidate_binary, created, database, dump, lab, new, old, restore, verify_lab
from traffic_http import config, sql


def interrupt(child):
    assert child.poll() is None
    child.kill()
    assert child.wait(timeout=8) == -signal.SIGKILL


def stop_during_write(db, files, uid, table, *, graceful=False):
    assert db in created and table in {"sessions", "notifications"}
    assert not graceful or table == "notifications"
    where = "NEW.ip_address='internal'" if table == "sessions" else "NEW.name='ai.automation'"
    # The trigger is scoped to this disposable database and the specific write.
    # Require the database to report the stall before interrupting the child.
    sql(db, f"""CREATE FUNCTION hold_fixture() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN PERFORM pg_sleep(3); RETURN NEW; END $$;
             CREATE TRIGGER hold_fixture BEFORE INSERT ON {table} FOR EACH ROW WHEN ({where})
             EXECUTE FUNCTION hold_fixture()""")
    env = config(db, files)
    url = f"http://{env['ASTERING_SERVICE_INTERFACE']}/api"
    child = sp.Popen([candidate_binary()], env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        lab["wait_for_service"](url)
        api = login(url)
        path = create(api, AGENT if table == "sessions" else SPEC)
        receipt = run(api, path, KEY)["id"]
        eventually(lambda: sql(db, """SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND wait_event='PgSleep'"""))
        if graceful:
            # The request has returned its durable receipt but the job owns
            # the unfinished notification. A normal stop must let it commit.
            child.terminate()
            assert child.wait(timeout=10) == 0
            assert notice_count(db) == 1
        elif table == "sessions":
            interrupt(child)
        else:
            # The first receipt update records "unknown" before notification
            # insertion. Hold the book lock so the committed notice is visible
            # while the final delivery status cannot yet be published.
            lock = files / ".tcymc-ai" / "conversations" / str(uid) / ".automations.lock"
            with lock.open("rb") as gate:
                fcntl.flock(gate, fcntl.LOCK_EX)
                eventually(lambda: notice_count(db) == 1)
                interrupt(child)
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=8)
        sql(db, f"DROP TRIGGER hold_fixture ON {table}; DROP FUNCTION hold_fixture()")
    return path, receipt


def verify(api, db, uid, agent, reminder):
    before = notice_count(db)
    path, receipt = agent
    row = run(api, path, KEY)
    assert row["id"] == receipt and row["status"] == "interrupted" and row["error_code"] == "INTERRUPTED"
    assert row["notification_status"] == "none" and row["finished"] and api(path + "/runs").json()["total"] == 1
    assert not sql(db, "SELECT 1 FROM sessions WHERE ip_address='internal'")
    path, receipt = reminder
    row = run(api, path, KEY)
    assert row["id"] == receipt and row["status"] == "succeeded" and row["notification_status"] == "unknown"
    assert row["finished"] and api(path + "/runs").json()["total"] == 1
    assert_notice(db, uid, path, row, SPEC)
    assert before == notice_count(db) == 1
    print("PASS", ".81" if api.legacy else "Rust", "retry both receipts, one delivered notification, no leaked SID")


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database("c") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        agent = stop_during_write(db, files, uid, "sessions")
        assert notice_count(db) == 0
        print("PASS stopped private child between durable claim and SID insertion")
        reminder = stop_during_write(db, files, uid, "notifications")
        assert notice_count(db) == 1
        print("PASS stopped private child after notification commit and before final publication")
        for app in (new, old):
            with app(db, files) as url:
                verify(login(url, app is old), db, uid, agent, reminder)
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        files = root / "files"
        files.mkdir()
        uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        path, receipt = stop_during_write(db, files, uid, "notifications", graceful=True)
        for app in (new, old):
            with app(db, files) as url:
                api = login(url, app is old)
                row = run(api, path, KEY)
                assert row["id"] == receipt and row["status"] == "succeeded"
                assert row["notification_status"] == "sent" and row["finished"]
                assert api(path + "/runs").json()["total"] == 1
                assert_notice(db, uid, path, row, SPEC)
                assert notice_count(db) == 1
        print("PASS SIGTERM drained the admitted run. Rust and .81 both retained the sent receipt once.")


if __name__ == "__main__":
    main()
