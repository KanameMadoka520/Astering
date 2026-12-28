"""Reproduce the .81 task/project lock inversion with local HTTP writers.

Each pair gets a fresh synthetic clone. A temporary trigger delays the old
comment listener or Rust INSERT while it holds the task lock. It takes no
project or task locks of its own.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
import time

from automation_contract import login
from restore import created, database, dump, new, old, psql, restore, verify_lab
from routine_contract import project
from teams_contract import EDITOR
from traffic_http import sql


@contextmanager
def observe(db):
    assert db in created
    # A persistent private connection can observe short waits without delay
    # from spawning docker exec. No query text or user data leaves PostgreSQL.
    with sp.Popen([*psql, db], stdin=sp.PIPE, stdout=sp.PIPE, text=True) as pg:
        def query(statement):
            pg.stdin.write(statement + ";\n")
            pg.stdin.flush()
            result = pg.stdout.readline()
            assert result, "observation connection closed"
            return result.strip()

        try:
            yield query
        finally:
            pg.stdin.close()
            assert pg.wait(timeout=10) == 0


def wait(check, timeout, message):
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, message
        time.sleep(.01)


def race(db, commenter, writer, expect_cycle):
    root, *_ = project(commenter)
    tid = commenter.create(root + "/tasks", {"title": "锁顺序"})
    item = "/tasks/" + str(tid)
    assert db in created and type(tid) is int and tid > 0
    # Both pause after taking the task lock. The old listener writes the
    # timestamp after commit. Rust holds both locks while inserting a comment.
    if commenter.legacy:
        table, action, field = "tasks", "UPDATE OF updated", "OLD.id"
    else:
        table, action, field = "task_comments", "INSERT", "NEW.task_id"
    sql(db, f"""CREATE FUNCTION hold_clock() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN PERFORM pg_advisory_xact_lock(72031,{tid}); RETURN NEW; END $$;
             CREATE TRIGGER hold_clock AFTER {action} ON {table}
             FOR EACH ROW WHEN ({field}={tid}) EXECUTE FUNCTION hold_clock()""")
    with ThreadPoolExecutor(2) as pool, observe(db) as query:
        before = int(query("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"))
        assert before == 0
        pid = int(query(f"SELECT pg_backend_pid() FROM pg_advisory_lock(72031,{tid})"))
        first = pool.submit(commenter, item + "/comments", code=201, data={"comment": "保留历史"})
        clock = f"""SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                     AND {pid}=ANY(pg_blocking_pids(pid))"""
        wait(lambda: query(f"SELECT COUNT(*) FROM ({clock}) q") == "1", 6, "clock did not reach barrier")
        if commenter.legacy:
            # The .81 listener runs after the comment has committed.
            first.result(timeout=3)
        since = query("SELECT EXTRACT(epoch FROM clock_timestamp())")
        second = pool.submit(writer, item, EDITOR, None, method="DELETE")
        pair = f"""SELECT EXISTS (SELECT 1 FROM pg_stat_activity waiter JOIN ({clock}) b
                 ON b.pid=ANY(pg_blocking_pids(waiter.pid))
                 WHERE waiter.datname=current_database())"""
        rollback = f"""SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                WHERE datname=current_database() AND state='idle' AND upper(trim(query)) LIKE 'ROLLBACK%'
                AND query_start >= to_timestamp({since}))"""
        if commenter.legacy and not expect_cycle:
            wait(lambda: query(rollback) == "t", 1, "no rollback before retry")
            assert query(pair) == "f"
            print("OBSERVED rollback under task contention")
        else:
            wait(lambda: query(pair) == "t", 3, "second writer did not queue")
            print("OBSERVED second writer behind comment operation")
        assert query(f"SELECT pg_advisory_unlock(72031,{tid})") == "t"
        cycle = """SELECT EXISTS (SELECT 1 FROM pg_stat_activity a
                 JOIN pg_stat_activity b ON a.pid=ANY(pg_blocking_pids(b.pid))
                 AND b.pid=ANY(pg_blocking_pids(a.pid))
                 WHERE a.datname=current_database() AND b.datname=current_database()
                 AND lower(a.query) LIKE '%update%projects%'
                 AND lower(b.query) LIKE '%tasks%for update%')"""
        if expect_cycle:
            wait(lambda: query(cycle) == "t", 1, "no task/project cycle")
            print("OBSERVED mutual wait on project UPDATE and task FOR UPDATE")
        a, b = first.result(timeout=10), second.result(timeout=10)
        print("HTTP", a.status_code, b.status_code)
        # PostgreSQL may abort either transaction. .81 reports a deadlocked
        # HTTP writer as 500. The pre-fix Rust writer maps 40P01 to 409.
        assert a.status_code == 201
        if expect_cycle:
            assert b.status_code in (204, 500 if writer.legacy else 409)
        else:
            assert b.status_code == 204
    sql(db, f"DROP TRIGGER hold_clock ON {table}; DROP FUNCTION hold_clock()")
    assert sql(db, f"SELECT comment FROM task_comments WHERE task_id={tid}") == "保留历史"
    deleted = b.status_code == 204
    assert sql(db, f"SELECT deleted_at IS NOT NULL FROM tasks WHERE id={tid}") == ("t" if deleted else "f")
    for table in ("task_buckets", "task_positions"):
        assert bool(sql(db, f"SELECT 1 FROM {table} WHERE task_id={tid} LIMIT 1")) != deleted


def run(legacy_commenter, legacy_writer, baseline):
    pair = " → ".join(".81" if legacy else "Rust" for legacy in (legacy_commenter, legacy_writer))
    print("PAIR", pair, flush=True)
    expect_cycle = legacy_commenter and (legacy_writer or baseline)
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        with ExitStack() as stack:
            source = stack.enter_context((old if legacy_commenter else new)(db, files))
            target = source if legacy_writer else stack.enter_context(new(db, files))
            race(db, login(source, legacy_commenter), login(target, legacy_writer), expect_cycle)
        count = int(sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"))
        print("DEADLOCKS", pair, count)
        assert count == int(expect_cycle)
        print("PASS", pair, "stored comment, deletion outcome and lock count")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", action="store_true", help="expect the mixed cycle on a pre-fix Rust binary")
    args = parser.parse_args()
    verify_lab()
    for old_clock, old_delete in ((True, True), (True, False), (False, False)):
        run(old_clock, old_delete, args.baseline)
