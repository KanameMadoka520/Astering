"""Reproduce the .81 listener overlap at two serial HTTP checks on one disposable clone."""

from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import os

from restore import created, database, dump, old, restore, verify_lab
from roundtrip import clients
from tasks_contention import observe, wait
from traffic_http import sql

PROJECT = 9  # The same synthetic shared project as the two roundtrip tests.
GATE = 72034
FILE = b"timing fixture"
DENIED = (403, 404)


def status(response, *expected):
    assert response.status_code in expected, ("HTTP", response.status_code, "expected", expected)
    return response


def versions(query, task):
    assert type(task) is int and task > 0
    raw = query(f"""SELECT t.xmin::text, p.xmin::text FROM tasks t
                    JOIN projects p ON p.id=t.project_id WHERE t.id={task}""")
    return tuple(map(int, raw.split("|")))


def committed_clock(query, task, before):
    def finished():
        task_clock, project_clock = versions(query, task)
        return task_clock == project_clock and task_clock not in before

    wait(finished, 8, "listener did not commit a new task and project clock")


def overlap(db, query, task, prepare, follow):
    assert db in created and type(task) is int and task > 0
    # Pause the real listener after its task write, before its project write.
    # Only its local deadlock timer is extended, so the HTTP waiter detects the cycle first.
    sql(db, f"""CREATE FUNCTION timing_hold_clock() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN
        PERFORM set_config('deadlock_timeout', '5s', true);
        PERFORM pg_advisory_xact_lock({GATE}, {task});
        RETURN NEW;
      END $$;
      CREATE TRIGGER timing_hold_clock AFTER UPDATE OF updated ON tasks
      FOR EACH ROW WHEN (OLD.id={task}) EXECUTE FUNCTION timing_hold_clock()""")
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            gate_pid = int(query(f"SELECT pg_backend_pid() FROM pg_advisory_lock({GATE},{task})"))
            try:
                prepare()
                listener = f"""SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                               AND {gate_pid}=ANY(pg_blocking_pids(pid))"""
                wait(lambda: query(f"SELECT count(*) FROM ({listener}) q") == "1", 5,
                     "listener did not reach task barrier")
                listener_pid = int(query(listener))
                request = pool.submit(follow)
                waiter = f"""SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                             AND {listener_pid}=ANY(pg_blocking_pids(pid))
                             AND lower(query) LIKE '%tasks%for update%'"""
                wait(lambda: query(f"SELECT count(*) FROM ({waiter}) q") == "1", 5,
                     "HTTP request did not reach task lock")
                waiter_pid = int(query(waiter))
            finally:
                assert query(f"SELECT pg_advisory_unlock({GATE},{task})") == "t"
            cycle = f"""SELECT {waiter_pid}=ANY(pg_blocking_pids({listener_pid}))
                         AND {listener_pid}=ANY(pg_blocking_pids({waiter_pid}))
                         AND EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid={listener_pid}
                           AND datname=current_database() AND lower(query) LIKE '%update%projects%')"""
            wait(lambda: query(cycle) == "t", 2, "task/project cycle not observed")
            return request.result(timeout=12)
    finally:
        sql(db, "DROP TRIGGER timing_hold_clock ON tasks; DROP FUNCTION timing_hold_clock()")


def exercise(db, base, rounds):
    _, owner, reader, editor, stranger = clients(base)

    def api(actor, method, path, **options):
        return actor.request(method, base + "/v2" + path, timeout=15, allow_redirects=False, **options)

    reader_id = status(api(reader, "GET", "/user"), 200).json()["id"]
    with observe(db) as query:
        def deadlocks():
            return int(query("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"))

        assert deadlocks() == 0
        for round_number, scenario, forced in product(
            range(1, rounds + 1), ("duplicate-assignee", "delete-after-attachment"), (False, True)
        ):
            task = status(api(owner, "POST", f"/projects/{PROJECT}/tasks",
                              json={"title": "Timing fixture"}), 201).json()["id"]
            path = f"/tasks/{task}"
            file_id = None
            if scenario == "duplicate-assignee":
                dest = path + "/assignees"
                payload = {"user_id": reader_id}
                status(api(stranger, "GET", dest), *DENIED)
                status(api(reader, "POST", dest, json=payload), 403)

                def prepare():
                    response = status(api(editor, "POST", dest, json=payload), 201)
                    assert response.json()["user_id"] == reader_id

                def follow():
                    return api(owner, "POST", dest, json=payload)

                expected = 400
            else:
                before_comment = versions(query, task)
                status(api(owner, "POST", path + "/comments", json={"comment": "Timing fixture"}), 201)
                committed_clock(query, task, before_comment)

                def prepare():
                    nonlocal file_id
                    response = status(api(owner, "POST", path + "/attachments",
                                          files={"files": ("lab.txt", FILE)}), 201)
                    attachment, = response.json()["success"]
                    file_id = attachment["file"]["id"]
                    for actor in (reader, stranger):
                        status(api(actor, "DELETE", path), *DENIED)
                    status(api(reader, "GET", path), 200)

                def follow():
                    return api(editor, "DELETE", path)

                expected = 204
            before = versions(query, task)
            count = deadlocks()
            if forced:
                response = overlap(db, query, task, prepare, follow)
                wait(lambda: deadlocks() > count, 5, "isolated deadlock counter did not advance")
                committed_clock(query, task, before)
            else:
                prepare()
                committed_clock(query, task, before)
                response = follow()
            delta = deadlocks() - count
            print(round_number, scenario, "overlap" if forced else "settled", "HTTP", response.status_code,
                  "mutual_waits", int(forced), "deadlocks", delta,
                  "class", "40P01" if delta else "none", flush=True)
            status(response, 500 if forced else expected)
            assert delta == int(forced)
            if scenario == "duplicate-assignee":
                if not forced:
                    assert response.json()["code"] == 4021
                items = status(api(reader, "GET", dest), 200).json()["items"]
                assert [item["id"] for item in items] == [reader_id]
            else:
                status(api(owner, "GET", path), *((200,) if forced else DENIED))
                download = status(api(owner, "GET", f"/drive/files/{file_id}/download"), 200)
                assert download.content == FILE
        assert deadlocks() == 2 * rounds
        print("PASS distinct fixtures, exact statuses, one cycle per overlap, no write replay", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, choices=range(1, 7), default=1)
    args = parser.parse_args()
    verify_lab()
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        files = root / "files"
        files.mkdir()
        archive = root / "dump"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        with old(db, files) as base:
            exercise(db, base, args.rounds)
