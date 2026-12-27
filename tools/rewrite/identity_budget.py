"""Reauthentication with synthetic accounts in private copies of the .81 schema."""
from base64 import b32decode
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import hmac
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Barrier
import time
from uuid import uuid4

import requests

from identity_contract import (ACCOUNTS, EMAIL, PASSWORD, REFRESH, accounts, call, error, login,
                               pair, pair_servers, remember, sessions, sql, user)
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import PROXY, candidate, redis_fixture, request

KEY = "astering:limits:v1:reauth:*"
INVALID = "intentional-invalid-fixture"
TOTP = "/v2/user/settings/totp"


def draft_code(draft):
    """RFC 6238 defaults for the ephemeral Rust enrollment in this test."""
    assert not draft["enabled"] and len(draft["secret"]) == 32
    step = (int(time.time()) // 30).to_bytes(8, "big")
    digest = hmac.digest(b32decode(draft["secret"]), step, "sha1")
    offset = digest[-1] & 15
    number = int.from_bytes(digest[offset:offset + 4], "big") & 0x7fff_ffff
    return f"{number % 1_000_000:06d}"


def check_limit(result):
    assert result.status_code == 429 and result.json()["code"] == 1041
    assert result.headers["X-RateLimit-Limit"] == "10"
    assert result.headers["X-RateLimit-Remaining"] == "0"
    assert 0 < int(result.headers["Retry-After"]) <= 901
    assert "no-store" in result.headers["Cache-Control"]
    assert not result.cookies and "Set-Cookie" not in result.headers
    return int(result.headers["X-RateLimit-Reset"])


def unchanged(db, uid, host, token, count):
    assert sql(db, f"SELECT status FROM users WHERE id={uid}") == "0"
    assert sessions(db, uid) == count
    assert call(host, "/v2/user", token=token).json()["id"] == uid
    assert not call(host, TOTP, token=token).json()["enabled"]
    assert sql(db, f"SELECT count(*) FROM user_tokens WHERE user_id={uid} AND kind=1") == "0"


def draft(db, host, *, previous):
    uid, account = user(host)
    token, _ = login(host, account)
    proof = {"password": account["password"]}
    call(host, TOTP + "/enroll", token=token, data=proof)
    for _ in range(10):
        error(host, TOTP + "/enable", 412, 1017, token=token, data={**proof, "passcode": INVALID})
    unchanged(db, uid, host, token, 1)
    if previous:
        error(host, TOTP + "/enroll", 412, 1015, token=token, data=proof)
    else:
        check_limit(call(host, TOTP + "/enroll", token=token, data=proof, code=429))
    print("PASS draft errors never lock account or revoke sessions", ".81" if previous else "memory")


def budget(db, left, right, *, redis=None, previous=False):
    uid, account = user(left)
    one, _ = login(left, account)
    two, _ = login(right, account)
    clients = ((left, one, "192.0.2.10"), (right, two, "192.0.2.11"))
    proof = {"password": account["password"]}
    setup = call(left, TOTP + "/enroll", token=one, data=proof).json()
    private = (one, two, account["username"], account["password"], setup["secret"], INVALID)
    if redis:
        key, = redis("keys", KEY).splitlines()
        assert re.fullmatch(r"astering:limits:v1:reauth:[0-9a-f]{64}", key)
        assert not any(value in key for value in private)
        assert set(redis("hkeys", key).splitlines()) == {"until", "hits"}
        assert redis("hget", key, "hits") == "0"
        assert 0 < int(redis("pttl", key)) <= 900000
        deadline = redis("hget", key, "until")
    # An empty factor must fail the reauthentication, without locking the
    # account or registering any login failure against the draft.
    error(right, TOTP + "/disable", 412, 1017, token=two, data={**proof, "totp_passcode": ""})
    if not previous:
        error(left, TOTP + "/enable", 412, 1017, token=one, data={**proof, "passcode": INVALID})
    error(right, TOTP + "/enroll", 412, 1015, token=two, data=proof)
    if redis:
        assert redis("hget", key, "hits") == "2"
        assert sql(db, f"SELECT count(*) FROM aster_totp_replay WHERE user_id={uid}") == "0"

    # One constant invalid fixture. The two requests race for the final slot.
    barrier = Barrier(2, timeout=10)

    def example(client, race=False):
        host, token, ip = client
        headers = {"Authorization": "Bearer " + token, "X-Forwarded-For": ip}
        path = "/v1/user/password" if not previous and token == two else PASSWORD
        with requests.Session() as session:
            session.trust_env = False
            if race:
                barrier.wait()
            result = session.post(host + path, headers=headers,
                                  json={"old_password": INVALID, "new_password": uuid4().hex},
                                  allow_redirects=False, timeout=12)
        assert "no-store" in result.headers["Cache-Control"]
        assert not any(value in result.text for value in private)
        return result

    for i in range(8 if previous else 7):
        result = example(clients[i % 2])
        assert result.status_code == 403 and result.json()["code"] == 1011
    if redis:
        assert redis("hget", key, "hits") == "9"
        assert redis("script", "flush") == "OK"
    with ThreadPoolExecutor(max_workers=2) as pool:
        failed, limited = sorted(pool.map(lambda c: example(c, True), clients), key=lambda r: r.status_code)
    assert failed.status_code == 403 and failed.json()["code"] == 1011
    assert limited.status_code == 429 and limited.json()["code"] == 1041
    unchanged(db, uid, left, one, 2)
    if previous:
        print("PASS .81 last slot, two sessions, 429/1041, both sessions retained")
        return
    reset = check_limit(limited)
    if redis:
        assert redis("keys", KEY) == key and redis("hget", key, "hits") == "10"
        assert deadline == redis("hget", key, "until")
        assert reset == int(deadline) // 1000
    for endpoint, method, data in (
        (PASSWORD, "POST", {"old_password": account["password"], "new_password": uuid4().hex}),
        (EMAIL, "PUT", {**proof, "new_email": uuid4().hex + "@example.test"}),
        (TOTP + "/enroll", "POST", proof),
        ("/v2/user/deletion/cancel", "POST", proof),
        ("/v2/user/export/download", "POST", proof),
    ):
        denied = call(right, endpoint, code=429, token=two, method=method, data=data)
        assert check_limit(denied) == reset
        assert not any(value in denied.text for value in private)
    unchanged(db, uid, right, two, 2)
    print("PASS one last slot, v1/v2, two sessions and IPs, fixed deadline on five routes",
          "two Redis clients" if redis else "memory")
    return two, proof


def local():
    with pair_servers() as (db, files, legacy, rust):
        draft(db, legacy, previous=True)
        draft(db, rust, previous=False)
        budget(db, legacy, legacy, previous=True)
        with candidate(db, files, **PROXY, SERVICE_ENABLEREGISTRATION="true",
                       RATELIMIT_ENABLED="true", RATELIMIT_LIMIT="100") as local:
            budget(db, local + "/api", local + "/api")


def active(db, left, right, redis):
    prior = set(redis("keys", KEY).splitlines())
    uid, account = user(left)
    one, first = login(left, account)
    two, second = login(right, account)
    device, _ = remember(left, one)
    proof = {"password": account["password"]}
    draft = call(left, TOTP + "/enroll", token=one, data=proof).json()
    key, = set(redis("keys", KEY).splitlines()) - prior
    code = draft_code(draft)
    data = {**proof, "passcode": code}

    # Force the write following successful proof to fail in this private DB.
    sql(db, f"ALTER TABLE totp ADD CONSTRAINT fixture_change CHECK(user_id <> {uid} OR NOT enabled)")
    try:
        failed = call(right, TOTP + "/enable", token=two, code=500, data=data)
        assert not any(v in failed.text for v in (code, draft["secret"], account["password"], two))
        assert redis("hget", key, "hits") == "0"
        assert sql(db, f"SELECT count(*) FROM aster_totp_replay WHERE user_id={uid}") == "0"
        unchanged(db, uid, left, one, 2)
    finally:
        sql(db, "ALTER TABLE totp DROP CONSTRAINT fixture_change")
    print("PASS failed factor write refunds reservation, rolls back consumption and retains both sessions")

    # Only the disposable Redis fixture is affected. A refund error after
    # COMMIT must not turn a successfully enabled factor into a retry.
    assert redis("acl", "setuser", "default", "-hincrby") == "OK"
    try:
        call(right, TOTP + "/enable", token=two, data=data)
        assert redis("hget", key, "hits") == "1"
    finally:
        assert redis("acl", "setuser", "default", "+hincrby") == "OK"
    assert sessions(db, uid) == 0
    assert not accounts(call(left, ACCOUNTS, cookie=device))
    for token, cookie in ((one, first), (two, second)):
        call(left, TOTP + "/enroll", code=401, token=token, data=proof)
        error(left, REFRESH, 401, 16002, data={}, cookie=cookie)
    assert redis("hget", key, "hits") == "1"
    print("PASS failed refund preserves committed activation, old SIDs, cookies and device remain revoked")

    deadline = time.monotonic() + 70
    while (current := draft_code(draft)) == code:
        if time.monotonic() > deadline:
            raise TimeoutError("No new authenticator passcode")
        time.sleep(.2)
    # Keep the new device's sign-ins separate from the many registrations
    # and initial sessions at the fixture's original IP. Keep real IP limits.
    address = "192.0.2.12"
    token, raw = pair(request(left, "/v2/login", ip=address, data={**account, "totp_passcode": current}))
    error(right, TOTP + "/disable", 412, 1039, token=token, data={**proof, "totp_passcode": current})
    assert redis("hget", key, "hits") == "1"
    assert sql(db, f"SELECT failures FROM aster_totp_replay WHERE user_id={uid}") == "0"

    # One invalid login and nine invalid reauthentication codes. These two
    # ledgers are independent, and genuine active-factor failures still lock.
    rejected = request(left, "/v2/login", 412, ip=address, data={**account, "totp_passcode": INVALID})
    assert rejected.json()["code"] == 1017 and "no-store" in rejected.headers["Cache-Control"]
    for i in range(9):
        error((left, right)[i % 2], TOTP + "/disable", 412, 1017, token=token,
              data={**proof, "totp_passcode": INVALID})
    assert redis("hget", key, "hits") == "10"
    assert sql(db, f"SELECT failures FROM aster_totp_replay WHERE user_id={uid}") == "10"
    assert sql(db, f"SELECT status FROM users WHERE id={uid}") == "3"
    assert sessions(db, uid) == 0
    call(right, "/v2/user", token=token, code=401)
    error(right, REFRESH, 401, 16002, data={}, cookie=raw)
    print("PASS replay refunded, ten active-factor failures lock and revoke across both processes")


def shared():
    # Migrate the private fixture before starting any shared-state nodes.
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work, ExitStack() as processes:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        sql(db, (ROOT / "server/migrations/0007_totp_replay.up.sql").read_text())
        files = root / "files"
        files.mkdir()
        with redis_fixture(files) as (opts, redis):
            settings = {**opts, **PROXY, "SERVICE_ENABLEREGISTRATION": "true",
                        "AUTH_TOTP_REQUIRE_SHARED": "true", "SERVICE_BCRYPTROUNDS": "4"}

            def start(**extra):
                config = {**settings, **extra}
                return processes.enter_context(candidate(db, files, **config)) + "/api"

            left = start()
            right = start(RATELIMIT_STORE="redis", KEYVALUE_TYPE="memory")
            two, proof = budget(db, left, right, redis=redis)
            with candidate(db, files, **settings) as third:
                check_limit(call(third + "/api", TOTP + "/enroll", token=two, data=proof, code=429))
            neighbor, second = user(right)
            other, _ = login(right, second)
            call(right, TOTP + "/enroll", token=other, data={"password": second["password"]})
            assert redis("dbsize", db=0) == "0" and len(redis("keys", KEY).splitlines()) == 2
            unchanged(db, neighbor, left, other, 1)
            print("PASS new process still denies, separate owner succeeds, private opaque keys, other DB empty")
            active(db, left, right, redis)

        # Only the temporary Redis was stopped. An existing session still
        # reads its own data, a password change fails before any write.
        failure = call(left, PASSWORD, token=other, code=503,
                       data={"old_password": second["password"], "new_password": uuid4().hex})
        assert not any(v in failure.text for v in (other, second["password"], opts["REDIS_PASSWORD"]))
        assert not failure.cookies
        unchanged(db, neighbor, right, other, 1)
        print("PASS unavailable store rejects sensitive mutation, no fallback or session loss")


if __name__ == "__main__":
    local()
    shared()
