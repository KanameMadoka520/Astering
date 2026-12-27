"""Cross-version account mail on closed loopback relays and a disposable .81 database."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from email.parser import BytesParser
from email.policy import default
from hashlib import sha256
import os
from pathlib import Path
from queue import Queue
import re
import secrets
from socketserver import StreamRequestHandler, ThreadingTCPServer
import subprocess as sp
from tempfile import TemporaryDirectory
from threading import Event, Thread

import requests

from identity_contract import LIMITS, user, login
from record_contention import compete
from restore import compose, created, database, dump, lab, out, restore, verify_lab
from traffic_http import candidate, sql

REQUEST = "/user/password/token"
RESET = "/user/password/reset"
CONFIRM = "/user/confirm"
EMAIL = "/user/settings/email"
RESEND = EMAIL + "/resend"


class Sink(StreamRequestHandler):
    def handle(self):
        def answer(value):
            self.wfile.write(value + b"\r\n")

        self.request.settimeout(12)
        answer(b"220 localhost")
        while line := self.rfile.readline(2048):
            if line.startswith(b"EHLO"):
                answer(b"250-localhost\r\n250 8BITMIME")
            elif line.startswith((b"HELO", b"NOOP", b"RSET", b"MAIL FROM:<sender@example.test>")):
                answer(b"250 OK")
            elif line.startswith(b"RCPT TO:") and b"@example.test>" in line:
                answer(b"250 OK")
            elif line == b"DATA\r\n":
                answer(b"354 go")
                raw = bytearray()
                while line := self.rfile.readline(4096):
                    if line == b".\r\n":
                        break
                    raw += line
                    assert len(raw) < 256 * 1024
                assert line == b".\r\n"
                message = BytesParser(policy=default).parsebytes(raw)
                self.server.messages.put(message)
                assert self.server.proceed.wait(8)
                failed = self.server.fail
                answer(b"550 synthetic rejection" if failed else b"250 accepted")
                if failed:
                    self.server.rejected.set()
            elif line == b"QUIT\r\n":
                answer(b"221 bye")
                return
            else:
                answer(b"550 unexpected")
                return


@contextmanager
def relay(port=0, container=None, db=None):
    if container:
        # The Go sandbox has its own loopback. Limit the switch to socket
        # construction after checking the exact temporary container.
        assert out("docker", "inspect", "-f", '{{index .Config.Labels "com.docker.compose.project"}}',
                   container) == "astering3-lab"
        assert db in created and out("docker", "inspect", "-f", '{{index .Config.Labels "astering.recovery"}}',
                                     container) == db
        pid = int(out("docker", "inspect", "-f", "{{.State.Pid}}", container))
        assert pid > 1

        def bind():
            with open("/proc/thread-self/ns/net", "rb") as current, open(f"/proc/{pid}/ns/net", "rb") as private:
                assert os.fstat(current.fileno()).st_ino != os.fstat(private.fileno()).st_ino
                os.setns(private.fileno(), os.CLONE_NEWNET)
                try:
                    return ThreadingTCPServer(("127.0.0.1", port), Sink)
                finally:
                    os.setns(current.fileno(), os.CLONE_NEWNET)
        with ThreadPoolExecutor(1) as pool:
            server = pool.submit(bind).result()
    else:
        server = ThreadingTCPServer(("127.0.0.1", port), Sink)
    with server:
        server.daemon_threads = True
        server.messages = Queue()
        server.proceed = Event()
        server.proceed.set()
        server.fail = False
        server.rejected = Event()
        service = Thread(target=server.serve_forever, daemon=True)
        service.start()
        try:
            yield server
        finally:
            server.proceed.set()
            server.shutdown()
            service.join()


def mail(port):
    return dict(**LIMITS, SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="true",
                MAILER_HOST="127.0.0.1", MAILER_PORT=str(port), MAILER_AUTHTYPE="none",
                MAILER_FROMEMAIL="sender@example.test", WEBHOOKS_ENABLED="false")


@contextmanager
def old_server(db):
    assert db in created
    flags = [opt for k, v in mail(12525).items() for opt in ("-e", "ASTERING_" + k + "=" + v)]
    container = out(*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
                    "--label", "astering.recovery=" + db, "-e", "ASTERING_DATABASE_DATABASE=" + db,
                    *flags, "baseline")
    try:
        base = f'http://{lab["address"](container)}:3456/api'
        lab["wait_for_service"](base)
        with relay(12525, container, db) as smtp:
            yield base, smtp
    finally:
        sp.run(["docker", "stop", "-t", "5", container], check=True, stdout=sp.DEVNULL)


@contextmanager
def new_server(db, files, capacity=100):
    with relay() as smtp, candidate(db, files, JOBS_MAIL="1", MAILER_QUEUELENGTH=str(capacity),
                                    **mail(smtp.server_address[1])) as server:
        yield server + "/api", smtp


def request(base, path, data=None, token=None, *, version=2, method="POST", code=200, cookie=None, echoed=()):
    headers = {"Origin": lab["ORIGIN"]}
    if token:
        headers["Authorization"] = "Bearer " + token
    if cookie:
        headers["Cookie"] = cookie
    with requests.Session() as client:
        client.trust_env = False
        reply = client.request(method, base + f"/v{version}" + path, headers=headers,
                               json=data, timeout=15, allow_redirects=False)
    if code is not None and reply.status_code != code:
        raise AssertionError((method, version, path, code, reply.status_code))
    observed = set()
    if isinstance(data, dict):
        for field in ("token", "new_password", "password"):
            secret = data.get(field)
            if isinstance(secret, str) and len(secret) >= 16:
                assert sha256(secret.encode()).hexdigest() not in reply.text
                if secret in reply.text:
                    observed.add(field)
    assert observed == set(echoed), (version, path, sorted(observed))
    return reply


def unpack(message):
    address = message["To"].addresses[0].addr_spec
    text = message.get_body(preferencelist=("plain",)).get_content()
    assert len(message["To"].addresses) == 1 and not message["Cc"] and not message["Bcc"]
    return address, text


def extract(text, fragment):
    links = re.findall(r"#(userPasswordReset|userEmailConfirm)=([A-Za-z0-9_-]+)", text)
    if not fragment:
        assert not links
        return text
    assert len(links) == 1 and links[0][0] == fragment
    return links[0][1]


def receive(smtp, address, fragment=None):
    to, text = unpack(smtp.messages.get(timeout=10))
    assert to == address
    return extract(text, fragment)


def snapshot(db, uid):
    # Compare account state, outstanding proofs and active sessions without
    # exposing their values in query text, assertion messages or output.
    assert type(uid) is int and uid > 0
    return sql(db, f"""SELECT status, email, pending_email, hashtextextended(password,0),
        (SELECT array_agg((id, kind, xmin::text) ORDER BY id) FROM user_tokens WHERE user_id={uid}),
        (SELECT array_agg(id ORDER BY id) FROM sessions WHERE user_id={uid}),
        (SELECT count(*) FROM oauth_codes WHERE user_id={uid})
        FROM users WHERE id={uid}""")


def proofs(db, uid, kind, *raw):
    stored = sql(db, f"SELECT token FROM user_tokens WHERE user_id={uid} AND kind={kind}").splitlines()
    assert sorted(stored) == sorted(sha256(link.encode()).hexdigest() for link in raw)


def expected(reply, status, code=None):
    actual = reply.status_code
    assert actual == status, (actual, status)
    if code is not None:
        actual = reply.json().get("code")
        assert actual == code, (actual, code)
    assert not reply.cookies
    if status == 200:
        assert reply.json().get("message")


def reject(base, path, data, status, error=None, **opts):
    reply = request(base, path, data, code=status, **opts)
    expected(reply, status, error)


def issued(base, path, data, **opts):
    reply = request(base, path, data, **opts)
    expected(reply, 200)


def fixture(db, host, channel, peer, version=2):
    uid, details = user(host)
    address = details["username"] + "@example.test"
    proof = receive(channel, address, "userEmailConfirm")
    proofs(db, uid, 2, proof)
    assert sql(db, f"SELECT status FROM users WHERE id={uid}") == "1"
    issued(peer, CONFIRM, {"token": proof}, version=version)
    reject(host, CONFIRM, {"token": proof}, 412, 1010)
    proofs(db, uid, 2)
    return uid, details, address


def bad_inputs(db, host, smtp, peer, baseline):
    uid, details, address = fixture(db, host, smtp, peer)
    valid = dict(new_email="change-" + address, password=details["password"])
    no_account = dict(email="unassigned-" + address)
    key, _ = login(host, details)
    before = snapshot(db, uid)
    fresh = secrets.token_urlsafe(16)
    unissued = {"token": secrets.token_urlsafe(16)}
    for version in (1, 2):
        method = "POST" if version == 1 else "PUT"
        shape = (400,) if version == 1 else (422,)
        invalid = (412, 2002) if version == 1 else (422, 2002)
        weak = (412, 2002) if version == 1 else (422,)
        required = (400, 1004)
        checks = (
            (REQUEST, {}, required),
            (REQUEST, {"email": None}, required),
            (REQUEST, {"email": "bad"}, invalid),
            (REQUEST, {"email": 5}, shape),
            (REQUEST, no_account, (404, 1005)),
            (REQUEST, {**no_account, "extra": 1}, (404, 1005) if version == 1 else shape),
            (RESET, {}, required),
            (RESET, {**unissued, "new_password": ""}, required if version == 1 else weak),
            (RESET, {**unissued, "new_password": "x"}, weak),
            (RESET, {**unissued, "new_password": "a" * 73}, weak),
            (RESET, {**unissued, "new_password": 3}, shape),
            (RESET, {"new_password": fresh}, (412, 1008)),
            (RESET, {**unissued, "new_password": fresh}, (412, 1009)),
            (RESET, {**unissued, "new_password": fresh, "extra": 1}, (412, 1009) if version == 1 else shape),
            (CONFIRM, {}, (412, 1010)),
            (CONFIRM, {"token": None}, (412, 1010)),
            (CONFIRM, {"token": 7}, shape),
            (CONFIRM, {**unissued, "extra": 1}, (412, 1010) if version == 1 else shape),
            (EMAIL, {}, invalid),
            (EMAIL, {**valid, "new_email": "bad"}, invalid),
            (EMAIL, {**valid, "new_email": 7}, shape),
            (EMAIL, {"new_email": valid["new_email"]}, required),
            (EMAIL, {**valid, "password": fresh}, (403, 1011)),
            (EMAIL, {**valid, "new_email": address}, (400, 1002)),
            (EMAIL, {**valid, "new_email": address, "extra": 1}, (400, 1002) if version == 1 else shape),
        )
        for path, data, result in (*checks, *((path, ["bad"], shape) for path in (EMAIL, REQUEST, RESET, CONFIRM))):
            opts = dict(token=key, method=method) if path == EMAIL else {}
            # .81 validation errors may echo input. Record the names only.
            # Rust must redact all request values on the same error paths.
            if baseline and isinstance(data, dict):
                if data.get("new_password") == "a" * 73:
                    opts["echoed"] = ("new_password",)
                if version == 2 and "extra" in data:
                    opts["echoed"] = set(data) & {"token", "password", "new_password"}
            reject(host, path, data, *result, version=version, **opts)
    for path, verb in ((EMAIL, "DELETE"), (RESEND, "POST")):
        reject(host, path, None, 412, 1035, method=verb, token=key)
    for path, verb in ((EMAIL, "PUT"), (EMAIL, "DELETE"), (RESEND, "POST")):
        reject(host, path, valid, 401, method=verb)
    assert before == snapshot(db, uid) and smtp.messages.empty()
    print("PASS 315 323 324 334 335 336 v1/v2 invalid input, extensions, anonymous and no-pending requests")


def request_reset(host, smtp, address, version=2):
    issued(host, REQUEST, {"email": address}, version=version)
    return receive(smtp, address, "userPasswordReset")


def reset_flow(db, host, smtp, peer, other, version):
    uid, details, address = fixture(db, host, smtp, peer, version)
    sessions = (login(host, details), login(peer, details))
    fresh = secrets.token_urlsafe(20)
    first = request_reset(host, smtp, address, version)
    second = request_reset(peer, other, address)
    proofs(db, uid, 1, first, second)
    data = {"token": first, "new_password": fresh}
    reject(peer, CONFIRM, {"token": first}, 412, 1010)
    reject(peer, RESET, {**data, "new_password": "x"}, 422)
    sql(db, f"UPDATE users SET status=2 WHERE id={uid}")
    before = snapshot(db, uid)
    reject(peer, REQUEST, {"email": address}, 412, 1020)
    reject(peer, RESET, data, 412, 1020, version=version)
    assert before == snapshot(db, uid)
    sql(db, f"UPDATE users SET status=3 WHERE id={uid}")
    issued(peer, RESET, data, version=version)
    text = receive(other, address)
    assert first not in text and fresh not in text
    assert sql(db, f"""SELECT status, (SELECT count(*) FROM sessions WHERE user_id={uid})
                          FROM users WHERE id={uid}""") == "0|0"
    proofs(db, uid, 1)
    for server, (key, cookie), proof in zip((host, peer), sessions, (first, second)):
        reject(server, RESET, {**data, "token": proof}, 412, 1009)
        request(server, "/user", method="GET", token=key, code=401)
        request(server, "/user/token/refresh", {}, cookie=cookie, code=401)
    login(host, {**details, "password": fresh})
    assert smtp.messages.empty() and other.messages.empty()
    print("PASS 323 324 cross-version reset, digest, disabled isolation, unlock, all links and sessions revoked")


def change_mail(host, smtp, key, details, address, version=2):
    recipient = "change-" + address
    data = {"password": details["password"], "new_email": recipient}
    issued(host, EMAIL, data, token=key, method="PUT" if version == 2 else "POST", version=version)
    messages = dict(unpack(smtp.messages.get(timeout=10)) for _ in range(2))
    assert set(messages) == {recipient, address}
    link = extract(messages[recipient], "userEmailConfirm")
    notice = extract(messages[address], None)
    assert recipient in notice and link not in notice
    assert all(details["password"] not in text for text in messages.values())
    return recipient, link


def profile(host, key, email, pending=""):
    for version in (1, 2):
        row = request(host, "/user", method="GET", token=key, version=version).json()
        assert row.get("email") == (email if version == 2 else None)
        assert (row.get("pending_email") or "") == pending


def email_flow(db, host, smtp, peer, other, version, modern_peer):
    uid, details, address = fixture(db, host, smtp, peer, version)
    key, _ = login(host, details)
    reset = request_reset(host, smtp, address)
    recipient, link = change_mail(host, smtp, key, details, address, version)
    proofs(db, uid, 2, link)
    profile(peer, key, address, recipient)
    before = snapshot(db, uid)
    reject(host, RESEND, None, 429, 1036, token=key)
    if modern_peer:
        reject(peer, RESEND, None, 429, 1036, token=key)
    reject(peer, RESET, dict(token=link, new_password=secrets.token_urlsafe(16)), 412, 1009)
    assert before == snapshot(db, uid)
    for status, err in ((2, 1020), (3, 1040)):
        sql(db, f"UPDATE users SET status={status} WHERE id={uid}")
        before = snapshot(db, uid)
        reject(peer, CONFIRM, {"token": link}, 412, err)
        assert before == snapshot(db, uid)
    sql(db, f"UPDATE users SET status=0 WHERE id={uid}")
    issued(peer, CONFIRM, {"token": link}, version=version)
    reject(host, CONFIRM, {"token": link}, 412, 1010)
    profile(host, key, recipient)
    proofs(db, uid, 2)
    # .81 keeps old-address reset links. Rust invalidates them on change.
    if modern_peer:
        proofs(db, uid, 1)
    else:
        proofs(db, uid, 1, reset)
    assert smtp.messages.empty() and other.messages.empty()
    print("PASS 315 335 336 cross-version confirmation, notice privacy, disabled/locked, resend, old-address policy")


def race(pool, endpoints, path, body, status, code, **opts):
    def send(base):
        return request(base, path, body, code=None, **opts)

    left, right = endpoints
    replies = compete(pool, lambda: send(left), lambda: send(right))
    assert sorted(reply.status_code for reply in replies) == [200, status]
    success = int(replies[1].status_code == 200)
    expected(replies[success], 200)
    expected(replies[1 - success], status, code)
    return success


def restart_and_race(db, root, old, legacy):
    with new_server(db, root) as (issuer, smtp):
        uid, details, address = fixture(db, issuer, smtp, old)
        key, _ = login(old, details)
        recipient, link = change_mail(issuer, smtp, key, details, address)
        other, second_details, mailbox = fixture(db, issuer, smtp, old)
        login(issuer, second_details)
        reset = request_reset(issuer, smtp, mailbox)
        initials, third = user(issuer)
        registration = receive(smtp, third["username"] + "@example.test", "userEmailConfirm")
        proofs(db, initials, 2, registration)
    assert smtp.messages.empty()

    with new_server(db, root) as (left, first), new_server(db, root) as (right, second), \
            ThreadPoolExecutor(2) as pool:
        endpoints, sinks = (left, right), (first, second)
        for host in endpoints:
            reject(host, RESEND, None, 429, 1036, token=key)
        proofs(db, uid, 2, link)
        # Registration has a different lifetime than password recovery and
        # address changes. Hide no timeouts behind the cleanup worker.
        sql(db, f"UPDATE user_tokens SET created=now()-interval '25 hours' WHERE user_id={initials}")
        race(pool, endpoints, CONFIRM, {"token": registration}, 412, 1010)
        proofs(db, initials, 2)
        assert sql(db, f"SELECT status FROM users WHERE id={initials}") == "0"

        sql(db, f"UPDATE user_tokens SET created=now()-interval '61 seconds' WHERE user_id={uid}")
        winner = race(pool, endpoints, RESEND, None, 429, 1036, token=key)
        renewed = receive(sinks[winner], recipient, "userEmailConfirm")
        assert renewed != link
        proofs(db, uid, 2, renewed)
        reject(old, CONFIRM, {"token": link}, 412, 1010)
        race(pool, endpoints, CONFIRM, {"token": renewed}, 412, 1010)
        profile(old, key, recipient)
        proofs(db, uid, 2)
        print("PASS 315 336 restart, registration lifetime, single confirmation and single resend across two processes")

        sql(db, f"""INSERT INTO oauth_codes(user_id,code,expires_at,created,client_id,
                  redirect_uri,code_challenge,code_challenge_method) VALUES
                  ({other},'fixture-grant',now()+interval '1 minute',now(),'fixture','','','')""")
        new_password = secrets.token_urlsafe(16)
        winner = race(pool, endpoints, RESET, dict(token=reset, new_password=new_password), 412, 1009)
        assert new_password not in receive(sinks[winner], mailbox)
        proofs(db, other, 1)
        assert sql(db, f"""SELECT (SELECT count(*) FROM sessions WHERE user_id={other}),
                         (SELECT count(*) FROM oauth_codes WHERE user_id={other})""") == "0|0"
        login(old, {**second_details, "password": new_password})
        assert first.messages.empty() and second.messages.empty()
        print("PASS 323 324 restart, a single reset notice, sessions and in-flight authorization revoked")

        uid, details, address = fixture(db, old, legacy, left)
        key, _ = login(old, details)
        reset = request_reset(old, legacy, address)
        recipient, proof = change_mail(old, legacy, key, details, address)
        sql(db, f"UPDATE user_tokens SET created=now()-interval '25 hours' WHERE user_id={uid}")
        before = snapshot(db, uid)
        reject(left, RESET, dict(token=reset, new_password=secrets.token_urlsafe(16)), 412, 1009)
        reject(right, CONFIRM, dict(token=proof), 412, 1010)
        assert snapshot(db, uid) == before
        # Cancel only the pending address, leaving unrelated proof records.
        issued(right, EMAIL, {}, method="DELETE", token=key)
        reject(old, RESEND, None, 412, 1035, token=key)
        proofs(db, uid, 1, reset)
        proofs(db, uid, 2)
        profile(old, key, address)
        assert first.messages.empty() and second.messages.empty()
        assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
        print("PASS 315 323 334 expiry at consumption, scoped cancellation, rollback client and no deadlocks")


def registration_reset(db, host, channel, peer, other):
    uid, details = user(host)
    address = details["username"] + "@example.test"
    initial = receive(channel, address, "userEmailConfirm")
    link = request_reset(host, channel, address)
    details["password"] = secrets.token_urlsafe(16)
    issued(host, RESET, {"token": link, "new_password": details["password"]})
    receive(channel, address)
    key, _ = login(peer, details)
    recipient, changed = change_mail(peer, other, key, details, address)
    proofs(db, uid, 2, changed)
    reject(host, CONFIRM, {"token": initial}, 412, 1010)
    profile(host, key, address, recipient)
    issued(host, EMAIL, {}, method="DELETE", token=key)
    reject(peer, CONFIRM, {"token": changed}, 412, 1010)
    proofs(db, uid, 2)
    print("PASS 315 323 334 335 registration by reset, no false cooldown or re-use of the activation link")


def ownership(db, old, legacy, app, smtp):
    uid, details, address = fixture(db, old, legacy, app)
    other, second, _ = fixture(db, app, smtp, old)
    key, _ = login(old, details)
    another, _ = login(app, second)
    reset = request_reset(old, legacy, address)
    _, link = change_mail(old, legacy, key, details, address)
    before = snapshot(db, uid)
    reject(app, EMAIL, None, 412, 1035, token=another, method="DELETE")
    reject(app, RESEND, None, 412, 1035, token=another)
    # A second account claims the destination between issue and confirmation.
    sql(db, f"UPDATE users SET email=(SELECT pending_email FROM users WHERE id={uid}) WHERE id={other}")
    sibling = snapshot(db, other)
    for service in (old, app):
        reject(service, CONFIRM, {"token": link}, 400, 1002)
        assert snapshot(db, uid) == before and snapshot(db, other) == sibling
    print("PASS 315 334 336 another account cannot cancel or resend, address claimed before confirmation")

    # Account type may change after issue. Only an unambiguous local
    # non-bot can request a new proof, and owner type is rechecked on use.
    sql(db, f"UPDATE users SET email=(SELECT email FROM users WHERE id={uid}) WHERE id={other}")
    reject(app, REQUEST, {"email": address}, 404, 1005)
    sql(db, f"UPDATE users SET email=username||'@example.test' WHERE id={other}")
    for edit in ("issuer='fixture'", f"issuer='local',bot_owner_id={other}"):
        sql(db, f"UPDATE users SET {edit} WHERE id={uid}")
        before = snapshot(db, uid)
        reject(app, REQUEST, {"email": address}, 404, 1005)
        reject(app, RESET, dict(token=reset, new_password=secrets.token_urlsafe(16)), 412, 1009)
        reject(app, CONFIRM, {"token": link}, 412, 1010)
        assert snapshot(db, uid) == before
    proofs(db, uid, 1, reset)
    proofs(db, uid, 2, link)
    assert smtp.messages.empty() and legacy.messages.empty()
    print("PASS 315 323 324 ambiguous address and account type recheck after issue")


def delivery_failures(db, root, old, legacy):
    with new_server(db, root, capacity=2) as (app, smtp):
        uid, details, address = fixture(db, old, legacy, app)
        key, _ = login(old, details)
        data = {"password": details["password"], "new_email": "change-" + address}
        blocker, _, destination = fixture(db, old, legacy, app)
        smtp.proceed.clear()
        try:
            # One message in DATA and one in the two-slot queue. A change
            # requires two more reservations and must roll back both.
            first = request_reset(app, smtp, destination)
            issued(app, REQUEST, {"email": destination})
            before = snapshot(db, uid)
            reject(app, EMAIL, data, 503, token=key, method="PUT")
            assert snapshot(db, uid) == before
        finally:
            smtp.proceed.set()
        second = receive(smtp, destination, "userPasswordReset")
        proofs(db, blocker, 1, first, second)

        # Fail during insertion or at commit. Neither attempt may trigger
        # cooldown, deliver a partial notice, or strand the address.
        sql(db, f"""CREATE FUNCTION stop_confirmation() RETURNS trigger AS $$
                  BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$ LANGUAGE plpgsql;
                  CREATE TRIGGER stop_confirmation BEFORE INSERT ON user_tokens
                  FOR EACH ROW WHEN (NEW.kind=2 AND NEW.user_id={uid})
                  EXECUTE FUNCTION stop_confirmation()""")
        try:
            reject(app, EMAIL, data, 500, token=key, method="PUT")
            assert snapshot(db, uid) == before
        finally:
            sql(db, "DROP TRIGGER stop_confirmation ON user_tokens; DROP FUNCTION stop_confirmation()")
        sql(db, f"""CREATE FUNCTION stop_commit() RETURNS trigger AS $$
                  BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$ LANGUAGE plpgsql;
                  CREATE CONSTRAINT TRIGGER stop_commit AFTER INSERT ON user_tokens
                  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind=2 AND NEW.user_id={uid})
                  EXECUTE FUNCTION stop_commit()""")
        try:
            reject(app, EMAIL, data, 500, token=key, method="PUT")
            assert snapshot(db, uid) == before
        finally:
            sql(db, "DROP TRIGGER stop_commit ON user_tokens; DROP FUNCTION stop_commit()")
        _, link = change_mail(app, smtp, key, details, address)
        proofs(db, uid, 2, link)
        issued(old, EMAIL, {}, method="DELETE", token=key)
        reject(app, CONFIRM, {"token": link}, 412, 1010)
        reject(app, EMAIL, data, 429, 1036, token=key, method="PUT")
        profile(old, key, address)
        proofs(db, uid, 2)
        assert smtp.messages.empty()
        print("PASS 334 335 queue pressure, INSERT and COMMIT rollback, immediate retry, cancellation and replay")

        # A negative SMTP reply is later than the commit. There is no
        # synchronous delivery guarantee or automatic switch to activation.
        smtp.fail = True
        pending, account = user(app)
        mailbox = account["username"] + "@example.test"
        proof = receive(smtp, mailbox, "userEmailConfirm")
        assert smtp.rejected.wait(5)
        smtp.fail = False
        proofs(db, pending, 2, proof)
        assert sql(db, f"SELECT status FROM users WHERE id={pending}") == "1"
        request_reset(app, smtp, destination)
        assert smtp.messages.empty()
        print("PASS 315 324 SMTP rejection after commit leaves registration pending, subsequent message accepted")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        with old_server(db) as (old, legacy):
            with new_server(db, root) as (new, modern):
                ownership(db, old, legacy, new, modern)
                for host, channel, peer, other in ((old, legacy, new, modern), (new, modern, old, legacy)):
                    print("Checking", ".81 -> Rust" if host == old else "Rust -> .81")
                    bad_inputs(db, host, channel, peer, host == old)
                    for version in (1, 2):
                        reset_flow(db, host, channel, peer, other, version)
                        email_flow(db, host, channel, peer, other, version, peer == new)
                    registration_reset(db, host, channel, peer, other)
            restart_and_race(db, root, old, legacy)
            delivery_failures(db, root, old, legacy)
        assert legacy.messages.empty()
