"""Independent synthetic account notices. No relay outside 127.0.0.1."""
from contextlib import contextmanager
import os
from pathlib import Path
from queue import Queue
from socketserver import ThreadingTCPServer, StreamRequestHandler
import subprocess as sp
from tempfile import TemporaryDirectory
from threading import Event, Thread
from traffic_http import BIN, candidate, config, sql
from restore import verify_lab, database, restore, dump
import requests


class Relay(StreamRequestHandler):
    def handle(self):
        def answer(text):
            self.wfile.write(text + b"\r\n")

        state = self.server
        self.request.settimeout(8)
        answer(b"220 localhost")
        while line := self.rfile.readline(2048):
            if line.startswith(b"EHLO"):
                answer(b"250-localhost\r\n250 8BITMIME")
            elif line == b"NOOP\r\n":
                state.events.put("reuse")
                answer(b"250 ok")
            elif line.startswith((b"MAIL FROM:<sender@example.test>", b"RCPT TO:<guest@example.test>")):
                answer(b"250 ok")
            elif line == b"DATA\r\n":
                answer(b"354 go")
                total = 0
                while line := self.rfile.readline(4096):
                    if line == b".\r\n":
                        break
                    total += len(line)
                    assert total < 32768
                assert 0 < total and line == b".\r\n"
                # Never store or echo the actual message or reset token.
                outcome = state.next
                state.next = "ok"
                state.events.put("data")
                assert state.proceed.wait(6)
                if outcome == "lost_ack":
                    return
                answer(b"250 sent")
                if outcome == "disconnect":
                    return
            elif line == b"QUIT\r\n":
                state.events.put("closed")
                answer(b"221 bye")
                return
            else:
                state.events.put("unexpected")
                answer(b"550 invalid")
                return


@contextmanager
def run(db, root, idle=30, capacity=2):
    with ThreadingTCPServer(("127.0.0.1", 0), Relay) as relay:
        relay.events = Queue()
        relay.proceed = Event()
        relay.proceed.set()
        relay.next = "ok"
        service = Thread(target=relay.serve_forever, daemon=True)
        service.start()
        settings = dict(JOBS_MAIL="1", MAILER_ENABLED="true", MAILER_HOST="127.0.0.1",
                        MAILER_AUTHTYPE="none", MAILER_FROMEMAIL="sender@example.test",
                        MAILER_PORT=str(relay.server_address[1]), MAILER_QUEUELENGTH=str(capacity),
                        MAILER_QUEUETIMEOUT=str(idle))
        try:
            with candidate(db, root, **settings) as base, requests.Session() as client:
                client.trust_env = False

                def emit(status=200):
                    r = client.post(base + "/api/v2/user/password/token",
                                    json={"email": "guest@example.test"}, timeout=5)
                    assert r.status_code == status, (r.status_code, status)

                def events(*expected):
                    for step in expected:
                        got = relay.events.get(timeout=5)
                        assert got == step, (got, step)
                try:
                    yield emit, events, relay
                finally:
                    relay.proceed.set()
        finally:
            relay.shutdown()
            service.join()
    assert relay.events.empty()


def check(db, root):
    sql(db, "UPDATE users SET email='guest@example.test' WHERE username='visitor'")
    for setting, value in (("MAILER_QUEUELENGTH", "-1"), ("MAILER_QUEUELENGTH", "4097"),
                           ("MAILER_QUEUETIMEOUT", "1ms"), ("MAILER_QUEUETIMEOUT", "3601")):
        result = sp.run([BIN, "doctor"], env=config(db, root, **{setting: value}),
                        capture_output=True, timeout=10)
        assert result.returncode != 0
    print("PASS invalid queue settings rejected even when SMTP is inactive")

    with run(db, root, idle=1) as (emit, events, relay):
        emit()
        events("data")
        emit()
        events("reuse", "data", "closed")
        emit()
        events("data", "closed")
    print("PASS live reuse, idle close and redial")

    with run(db, root, idle=0, capacity=0) as (emit, events, relay):
        for _ in range(2):
            emit()
            events("data", "closed")
    print("PASS zero idle disables reuse and zero queue still reserves email-change slots")

    with run(db, root, idle=1) as (emit, events, relay):
        relay.next = "disconnect"
        emit()
        events("data")
        relay.next = "lost_ack"
        emit()
        events("data")
        # No retry of an ambiguous send. Next notice must use a fresh connection.
        emit()
        events("data", "closed")
    print("PASS disconnected NOOP, lost acknowledgement and no duplicate DATA")

    with run(db, root, idle=2) as (emit, events, relay):
        relay.proceed.clear()
        emit()
        events("data")
        emit()
        emit()
        count = "SELECT count(*) FROM user_tokens WHERE kind=1"
        before = sql(db, count)
        emit(503)
        assert before == sql(db, count)
        relay.proceed.set()
        events("reuse", "data", "reuse", "data", "closed")
    print("PASS full queue refuses before committing another token, accepted notices delivered once")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "state"
        restore(db, pg, dump("reference", pg))
        files = root / "files"
        files.mkdir()
        check(db, files)
