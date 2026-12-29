"""Hold a synthetic SMTP receipt across SIGTERM, then restart on the same lab database."""

import os
import subprocess as sp
import time
from contextlib import contextmanager
from pathlib import Path
from queue import Queue
from socketserver import ThreadingTCPServer
from tempfile import TemporaryDirectory
from threading import Event, Thread

import requests

from mail_queue import Relay
from traffic_http import BIN, config, sql
from restore import ROOT, database, dump, restore, verify_lab

OUTBOX = "astering_notification_outbox"


@contextmanager
def process(db, files, port):
    env = config(
        db,
        files,
        JOBS_NOTIFICATION_MAIL="1",
        MAILER_ENABLED="true",
        MAILER_HOST="127.0.0.1",
        MAILER_AUTHTYPE="none",
        MAILER_FROMEMAIL="sender@example.test",
        MAILER_PORT=str(port),
    )
    proc = sp.Popen([BIN], env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        with requests.Session() as client:
            client.trust_env = False
            for _ in range(80):
                if proc.poll() is not None:
                    raise RuntimeError("Rust exited during startup")
                try:
                    if (
                        client.get(
                            "http://" + env["ASTERING_SERVICE_INTERFACE"] + "/health", timeout=2
                        ).status_code
                        == 200
                    ):
                        break
                except requests.ConnectionError:
                    pass
                time.sleep(0.05)
            else:
                raise TimeoutError("service startup")
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=12)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise
        assert proc.returncode == 0, proc.returncode


def seed(db):
    migration = ROOT / "server/migrations/0005_notification_mail.up.sql"
    sql(db, migration.read_text())
    sql(
        db,
        """
    UPDATE users SET email='guest@example.test' WHERE id=4;
    DELETE FROM subscriptions WHERE entity_type=2 AND user_id=4 AND entity_id=9;
    INSERT INTO subscriptions(entity_type,entity_id,user_id,muted,created)
        VALUES(2,9,4,false,now());
    BEGIN;
    SET LOCAL astering.capture_mail='on';
    INSERT INTO notifications(name,notification,notifiable_id,project_id,created)
      SELECT 'project.created','{"project":{"id":9,"title":"Shared map"}}',4,9,now()
      FROM generate_series(1,2);
    COMMIT;""",
    )
    assert pending(db) == "2|0"


def pending(db):
    return sql(db, f"SELECT count(*), count(sending_at) FROM {OUTBOX}").strip()


def check(db, files, relay, lost):
    seed(db)
    relay.events = Queue()
    relay.proceed = Event()
    relay.next = "lost_ack" if lost else "ok"
    port = relay.server_address[1]
    with process(db, files, port) as current:
        try:
            assert relay.events.get(timeout=8) == "data"
            assert pending(db) == "2|1"
            current.terminate()
            time.sleep(0.4)
            waited = current.poll() is None
            relay.proceed.set()
            current.wait(timeout=10)
        finally:
            relay.proceed.set()
    after = pending(db)
    expected = "2|1" if lost else "1|0"
    print("first stop", "lost ack" if lost else "ack", "waited", waited, "rows|claimed", after)
    # A polite SMTP QUIT is allowed. No second DATA may start during drain.
    extras = list(relay.events.queue)
    print("relay after first stop", extras)
    assert waited and after == expected and extras in ([], ["closed"])
    if extras:
        assert relay.events.get_nowait() == "closed"
    with process(db, files, port):
        assert relay.events.get(timeout=6) == "data"
        deadline = time.monotonic() + 5
        target = "1|1" if lost else "0|0"
        while pending(db) != target and time.monotonic() < deadline:
            time.sleep(0.1)
        assert pending(db) == target
        time.sleep(0.35)
    assert pending(db) == target
    assert not [item for item in list(relay.events.queue) if item != "closed"]
    print("PASS restart sends only the pending message, unresolved", int(lost))


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, ThreadingTCPServer(("127.0.0.1", 0), Relay) as relay:
        service = Thread(target=relay.serve_forever, daemon=True)
        service.start()
        try:
            root = Path(work)
            source = dump("reference", root / "state")
            for lost in (False, True):
                with database("a") as db:
                    restore(db, root / "state", source)
                    files = root / str(lost)
                    files.mkdir()
                    check(db, files, relay, lost)
        finally:
            relay.shutdown()
            service.join()
