"""One private application with every poller, a held task write and a real service restart."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from entry_contract import call, signup
from restore import database, lab, verify_lab
from traffic_http import BIN, config, sql, request

JOBS = (
    "REMINDERS",
    "PROJECT_VERSIONS",
    "TASK_EXPIRY",
    "ACCOUNT_EXPIRY",
    "AUTOMATIONS",
    "WEBHOOKS",
    "NOTIFICATION_MAIL",
    "EXPORT_EXPIRY",
    "BARK",
    "OVERDUE",
    "ACCOUNT_WARNINGS",
    "AUTH_MAINTENANCE",
)


@contextmanager
def process(db, files):
    options = {"JOBS_" + job: "1" for job in JOBS}
    env = config(
        db,
        files,
        **options,
        SERVICE_ENABLEREGISTRATION="true",
        MAILER_ENABLED="false",
        WEBHOOKS_ENABLED="true",
    )
    interface = env["ASTERING_SERVICE_INTERFACE"]
    assert interface.startswith("127.0.0.1:")
    child = sp.Popen([BIN], env=env, stdout=sp.DEVNULL, stderr=sp.PIPE)
    try:
        base = "http://" + interface
        for _ in range(120):
            if child.poll() is not None:
                issue = child.stderr.read().decode(errors="ignore").strip().splitlines()
                if issue and issue[-1].startswith(("Expected ", "Cannot ", "Invalid ")):
                    print(issue[-1][:80])
                raise RuntimeError("lab worker startup refused")
            try:
                with socket.create_connection(("127.0.0.1", int(interface.split(":")[1])), 0.1):
                    break
            except OSError:
                time.sleep(0.05)
        lab["wait_for_service"](base + "/api")
        request(base, "/ready")
        yield base + "/api", child, int(interface.split(":")[1])
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=12)
            except sp.TimeoutExpired:
                child.kill()
                child.wait()
                raise
        child.stderr.close()
    assert child.returncode == 0


def wait_for_held_write(db, child, port, result=None):
    deadline = time.monotonic() + 6
    while not sql(
        db,
        """SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event='PgSleep'""",
    ):
        assert result is None or not result.done()
        assert child.poll() is None and time.monotonic() < deadline
        time.sleep(0.04)
    child.terminate()
    deadline = time.monotonic() + 1
    while True:
        with socket.socket() as test:
            test.settimeout(0.18)
            if test.connect_ex(("127.0.0.1", port)):
                break
        assert time.monotonic() < deadline
        time.sleep(0.03)
    assert child.poll() is None


def protected_write(db, work, project, token):
    # Keep the TCP connection alive through shutdown, then discard *all*
    # response bytes. No HTTP status or new task ID reaches the caller.
    path = f"/api/v2/projects/{project}/tasks/with-receipt"
    headers = {
        "Origin": lab["ORIGIN"],
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "Idempotency-Key": str(uuid4()),
    }
    task_title = "Retry once"
    body = json.dumps({"title": task_title})
    rows = "SELECT count(*) FROM astering_task_creations"
    find = "SELECT id FROM tasks WHERE title='Retry once'"
    initial = int(sql(db, rows))
    with process(db, work) as (_, child, port):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=9)
        try:
            conn.request("POST", path, body=body, headers=headers)
            wait_for_held_write(db, child, port)
            assert child.wait(timeout=7) == 0
        finally:
            conn.close()
    expected = int(sql(db, find))
    assert int(sql(db, rows)) == initial + 1
    with process(db, work) as (base, _, port):
        for data, status in ((body, 201), (json.dumps({"title": "Changed"}), 409), (body, 201)):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=9)
            try:
                conn.request("POST", path, body=data, headers=headers)
                response = conn.getresponse()
                assert response.status == status, (status, response.status)
                raw = response.read()
                if status == 201:
                    assert json.loads(raw)["id"] == expected
            finally:
                conn.close()
        assert int(sql(db, rows)) == initial + 1
        assert int(sql(db, find)) == expected
        assert int(sql(db, "SELECT count(*) FROM tasks WHERE title='Changed'")) == 0
        assert call(base, f"/tasks/{expected}", token=token)["title"] == task_title
    print(
        "PASS SIGTERM during protected insert, lost response, restart, original receipt twice, changed body refused"
    )


def check(db, work):
    sp.run(
        [BIN, "migrate", "init"], env=config(db, work), capture_output=True, timeout=30, check=True
    )
    with process(db, work) as (base, child, port):
        account = signup()
        call(base, "/register", 201, data=account)
        credentials = {k: account[k] for k in ("username", "password")}
        token = call(base, "/login", data=credentials)["token"]
        project = call(base, "/projects", 201, data={"title": "Signal handover"}, token=token)["id"]
        sql(
            db,
            """CREATE FUNCTION hold_write() RETURNS trigger LANGUAGE plpgsql
             AS $$ BEGIN PERFORM pg_sleep(3); RETURN NEW; END $$;
             CREATE TRIGGER hold_write BEFORE INSERT ON tasks FOR EACH ROW
             WHEN (NEW.title IN ('Finish once','Retry once')) EXECUTE FUNCTION hold_write()""",
        )
        with ThreadPoolExecutor(max_workers=1) as pool:
            result = pool.submit(
                call,
                base,
                f"/projects/{project}/tasks",
                201,
                token=token,
                data={"title": "Finish once"},
            )
            wait_for_held_write(db, child, port, result)
            assert not result.done() and child.poll() is None
            task = result.result(timeout=7)["id"]
            assert child.wait(timeout=6) == 0
            print(
                "PASS listener stopped accepting while the in-flight task committed with HTTP 201"
            )
    with process(db, work) as (base, child, _):
        assert call(base, f"/tasks/{task}", token=token)["title"] == "Finish once"
        assert sql(db, "SELECT count(*) FROM tasks WHERE title='Finish once'").strip() == "1"
        child.terminate()
        assert child.wait(timeout=6) == 0
        print(
            "PASS all pollers restarted and stopped with exactly one task and the original session"
        )
    protected_write(db, work, project, token)


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("c") as db, TemporaryDirectory() as work:
        check(db, Path(work))
