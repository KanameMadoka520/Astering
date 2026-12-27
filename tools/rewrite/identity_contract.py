"""Compare .81 and candidate identity operations against independent synthetic users.

Run via tools/rewrite/lab only. Never log response bodies or authentication material.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
from uuid import uuid4

import requests

from restore import compose, created, database, dump, lab, out, restore, verify_lab
from traffic_http import candidate, sql

call, pair, normalized = lab["call"], lab["pair"], lab["normalized"]
ACCOUNTS = "/v2/user/account-sessions"
SESSIONS = "/v2/user/sessions"
REFRESH = "/v2/user/token/refresh"
EMAIL = "/v2/user/settings/email"
PASSWORD = "/v2/user/password"
DEVICE = lab["DEVICE"]
# A burst of many distinct successful logins here tests semantics independently
# of the production quota. traffic_http.py checks the real budget separately.
LIMITS = {"RATELIMIT_NOAUTHLIMIT": "300", "RATELIMIT_TOKENREFRESHLIMIT": "300"}


@contextmanager
def pair_servers():
    if not __debug__:
        raise RuntimeError("Enable assertions")
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        assert db in created
        limits = [arg for k, v in LIMITS.items() for arg in ("-e", "ASTERING_" + k + "=" + v)]
        container = out(*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
                        "-e", "ASTERING_DATABASE_DATABASE=" + db, *limits, "baseline")
        try:
            go = f'http://{lab["address"](container)}:3456/api'
            lab["wait_for_service"](go)
            with candidate(db, files, SERVICE_ENABLEREGISTRATION="true", **LIMITS) as app:
                yield db, files, go, app + "/api"
        finally:
            sp.run(["docker", "stop", "-t", "5", container], check=True, stdout=sp.DEVNULL)


def user(host):
    data = {"username": "check-" + uuid4().hex[:15], "password": uuid4().hex}
    reply = call(host, "/v2/register", code=201,
                 data={**data, "email": data["username"] + "@example.test"})
    return reply.json()["id"], data


def login(host, data):
    return pair(call(host, "/v2/login", data=data))


def sessions(db, uid):
    return int(sql(db, f"SELECT count(*) FROM sessions WHERE user_id={uid}"))


def error(host, path, status, expected, **kwargs):
    reply = call(host, path, code=status, **kwargs)
    code = reply.json().get("code")
    assert code == expected, (path, expected, code)
    return reply


def accounts(reply):
    body = reply.json()
    assert body["limit"] == 5
    rows = body["accounts"]
    assert isinstance(rows, list) and len(rows) <= body["limit"]
    assert all(set(row) == {"user_id", "session_id", "username", "name", "last_active"} for row in rows)
    # Omit timestamps here because recent .81 middleware updates can race reads.
    result = {row["user_id"]: row["session_id"] for row in rows}
    assert len(result) == len(rows) == len(set(result.values()))
    return result


def remember(host, auth, device=None):
    reply = call(host, ACCOUNTS + "/remember", token=auth, cookie=device, data={})
    found = [c for c in reply.cookies if c.name == DEVICE]
    assert len(found) == 1 and found[0].has_nonstandard_attr("HttpOnly")
    cookie = DEVICE + "=" + found[0].value
    assert len(found[0].value) == 64 and found[0].value not in reply.text
    if device:
        assert cookie == device
    return cookie, accounts(reply)


def denied_intent(host, auth, device, sid):
    with requests.Session() as client:
        client.trust_env = False
        for override in ({"Origin": "https://other.invalid"}, {"X-Astering-Account-Intent": None}):
            headers = {"Authorization": "Bearer " + auth, "Cookie": device, "Origin": lab["ORIGIN"],
                       "X-Astering-Account-Intent": "manage", **override}
            for action in ("", "remember", "switch", "forget", "clear"):
                path = ACCOUNTS + ("/" + action if action else "")
                data = {"session_id": sid} if action in ("switch", "forget") else {}
                reply = client.request("POST" if action else "GET", host + path, headers=headers,
                                       json=data if action else None, timeout=8, allow_redirects=False)
                assert reply.status_code == 403 and not reply.cookies, (action, reply.status_code)


def devices(db, host, peer):
    uid, owner = user(host)
    token, raw = login(host, owner)
    another, _ = login(peer, owner)
    assert accounts(call(host, ACCOUNTS)) == {}
    assert accounts(call(host, ACCOUNTS, token=token)) == {}
    call(host, ACCOUNTS + "/remember", code=401, data={})
    device, entries = remember(host, token)
    sid = entries[uid]
    denied_intent(host, token, device, sid)
    assert remember(host, token, device)[1] == entries
    other, second = remember(peer, another)
    assert device != other and second[uid] != sid
    call(host, ACCOUNTS + "/switch", cookie=other, data={"session_id": sid}, code=401)
    for service in (peer, host):
        assert accounts(call(service, ACCOUNTS, cookie=device)) == entries
        assert accounts(call(service, ACCOUNTS, cookie=other)) == second
        first = call(service, SESSIONS + "?per_page=1", token=token).json()
        assert first["total"] == 2 and len(first["items"]) == 1
        rows = call(service, SESSIONS, token=token).json()["items"]
        assert {r["id"] for r in rows} == {sid, second[uid]}
        assert all(not {"token", "token_hash", "refresh_token"}.intersection(r) for r in rows)
        old = call(service, "/v1/user/sessions?per_page=1", token=token)
        assert old.headers["x-pagination-total-pages"] == "2"
        assert old.headers["x-pagination-result-count"] == "1"
    switched, refresh = pair(call(host, ACCOUNTS + "/switch", cookie=device, data={"session_id": sid}))
    assert raw != refresh and call(peer, "/v2/user", token=switched).json()["id"] == uid
    assert not error(peer, REFRESH, 401, 16002, data={}, cookie=raw).cookies
    replacement, _ = login(host, owner)
    device, entries = remember(host, replacement, device)
    assert entries[uid] != sid and sessions(db, uid) == 2
    assert not error(host, REFRESH, 401, 16002, data={}, cookie=refresh).cookies
    call(peer, ACCOUNTS + "/switch", cookie=device, data={"session_id": sid}, code=401)
    print("PASS 303 306 307 328 same-origin, minimal projection, SID retention, rotation and replacement")

    for _ in range(4):
        extra, data = user(peer)
        alt, _ = login(peer, data)
        device, entries = remember(host, alt, device)
        assert extra in entries
    assert len(entries) == 5
    sixth_id, data = user(peer)
    sixth, _ = login(peer, data)
    denied = call(host, ACCOUNTS + "/remember", token=sixth, cookie=device, data={}, code=409)
    assert not denied.cookies and accounts(call(peer, ACCOUNTS, cookie=device)) == entries
    assert sessions(db, sixth_id) == 1
    call(host, SESSIONS + "/" + second[uid], token=alt, method="DELETE", code=403)
    assert sessions(db, uid) == 2
    call(host, SESSIONS + "/" + second[uid], token=replacement, method="DELETE", code=204)
    error(host, SESSIONS + "/" + second[uid], 404, 16001, token=replacement, method="DELETE")
    assert not accounts(call(peer, ACCOUNTS, cookie=other))
    assert sessions(db, uid) == 1
    print("PASS 306 328 329 capacity, unrelated login retained, scoped revocation and missing session")

    independent, _ = login(peer, owner)
    separate, kept = remember(peer, independent)
    sql(db, f"UPDATE users SET status=2 WHERE id={extra}")
    for source in (host, peer):
        assert extra not in accounts(call(source, ACCOUNTS, cookie=device))
    call(host, ACCOUNTS + "/switch", cookie=device, data={"session_id": entries[extra]}, code=412)
    sql(db, f"UPDATE users SET status=0 WHERE id={extra}")
    call(host, ACCOUNTS + "/forget", cookie=separate, data={"session_id": entries[extra]}, code=204)
    assert sessions(db, extra) == 1
    call(host, ACCOUNTS + "/forget", cookie=device, data={"session_id": entries[extra]}, code=204)
    assert sessions(db, extra) == 0
    del entries[extra]
    assert accounts(call(peer, ACCOUNTS, cookie=device)) == entries
    empty = call(host, ACCOUNTS + "/clear", cookie=device, data={}, code=204)
    assert DEVICE + "=" in empty.headers["Set-Cookie"]
    assert not accounts(call(peer, ACCOUNTS, cookie=device))
    assert all(sessions(db, key) == (1 if key == uid else 0) for key in entries)
    assert accounts(call(peer, ACCOUNTS, cookie=separate)) == kept
    assert call(peer, "/v2/user", token=independent).json()["id"] == uid
    print("PASS 303 304 305 307 disabled login excluded, foreign forget inert, clear scoped to one device")


def rotation(db, host, peer):
    uid, owner = user(host)
    token, old = login(host, owner)
    error(host, REFRESH, 401, 16005, data={})
    _, fresh = pair(call(host, REFRESH, data={}, cookie=old))
    assert old != fresh and sessions(db, uid) == 1
    assert not error(peer, REFRESH, 401, 16002, data={}, cookie=old).cookies
    sql(db, f"UPDATE sessions SET last_active='2000-01-01' WHERE user_id={uid}")
    expired = error(host, REFRESH, 401, 16003, data={}, cookie=fresh)
    assert sessions(db, uid) == 0 and len(expired.headers["Set-Cookie"].split("HttpOnly")) == 3
    assert not error(peer, REFRESH, 401, 16002, data={}, cookie=fresh).cookies
    print("PASS 364 missing, replay and expired cookies, persistent SID and expired row removal")


def race(db, files, rust):
    uid, owner = user(rust)
    _, old = login(rust, owner)

    def rotate(host):
        with requests.Session() as client:
            client.trust_env = False
            return client.post(host + REFRESH, headers={"Cookie": old, "Origin": lab["ORIGIN"]},
                               json={}, timeout=10, allow_redirects=False)

    with candidate(db, files, **LIMITS) as second, ThreadPoolExecutor(max_workers=2) as pool:
        results = sorted(pool.map(rotate, (rust, second + "/api")), key=lambda r: r.status_code)
    winner, loser = results
    assert winner.status_code == 200 and loser.status_code == 401
    assert not loser.cookies and "Set-Cookie" not in loser.headers
    assert loser.json()["code"] in (16002, 16004)
    token, new = pair(winner)
    assert new != old and sessions(db, uid) == 1
    assert call(rust, "/v2/user", token=token).json()["id"] == uid
    pair(call(rust, REFRESH, cookie=new, data={}))
    print("PASS 364 two candidate processes, one winner, losing response cannot clear winner cookies")


def main():
    with pair_servers() as (db, files, go, rust):
        for label, host, peer in ((".81", go, rust), ("Rust", rust, go)):
            print("Identity writer", label)
            devices(db, host, peer)
            rotation(db, host, peer)
        race(db, files, rust)


if __name__ == "__main__":
    main()
