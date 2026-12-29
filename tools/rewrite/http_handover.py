"""One private application with every poller, a held task write and a real service restart."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time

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
             WHEN (NEW.title='Finish once') EXECUTE FUNCTION hold_write()""",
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
            deadline = time.monotonic() + 6
            while not sql(
                db,
                """SELECT 1 FROM pg_stat_activity
                WHERE datname=current_database() AND wait_event='PgSleep'""",
            ):
                assert not result.done() and time.monotonic() < deadline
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


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("c") as db, TemporaryDirectory() as work:
        check(db, Path(work))
