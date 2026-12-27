"""Differential email, settings, password and real TOTP lifecycle on a temporary DB."""
from uuid import uuid4
import time

import pyotp

from identity_contract import (EMAIL, PASSWORD, REFRESH, ACCOUNTS, accounts, call, error, login,
                               normalized, pair, pair_servers, remember, sessions, sql, user)

AVATAR = "/v2/user/settings/avatar/provider"
GENERAL = "/v2/user/settings/general"
TOTP = "/v2/user/settings/totp"


def settings(db, host, peer, *, previous):
    uid, owner = user(host)
    other, second = user(peer)
    jwt, _ = login(host, owner)
    alternate, _ = login(peer, second)
    values = {"timezone": "Asia/Shanghai", "week_start": 1,
              "frontend_settings": {"a": {"b": True, "other": ["one", 4]}}}
    call(host, GENERAL, token=jwt, method="PATCH", data=values)
    call(host, AVATAR, token=jwt, method="PUT", data={"avatar_provider": "marble"})
    for endpoint in (GENERAL, AVATAR):
        for service in (peer, host):
            call(service, endpoint, code=401)
        source = normalized(call(host, endpoint, token=jwt))
        assert source == normalized(call(peer, endpoint, token=jwt))
        mine = values if endpoint == GENERAL else {"avatar_provider": "marble"}
        assert all(source[k] == v for k, v in mine.items())
        assert not {"token", "password", "secret", "email"}.intersection(source)
        stranger = normalized(call(host, endpoint, token=alternate))
        assert stranger != source
    print("PASS 331 337 two owners, no anonymous reads, exact avatar and nested settings projections")

    for key in (uid, other):
        # No SMTP needed here. mail_http.py exercises real staging and sends
        # only to an internal local SMTP service. Keep independent reset links.
        sql(db, f"""UPDATE users SET pending_email='pending-{key}@example.test' WHERE id={key};
             INSERT INTO user_tokens(user_id,token,kind,created) VALUES
             ({key},'{uuid4().hex + uuid4().hex}',2,current_timestamp),
             ({key},'{uuid4().hex + uuid4().hex}',1,current_timestamp)""")
    call(host, EMAIL, method="DELETE", code=401)
    assert call(host, EMAIL, token=jwt, method="DELETE").json()["message"]
    error(peer, EMAIL, 412, 1035, token=jwt, method="DELETE")
    for key, guard, retained in ((uid, jwt, "1"), (other, alternate, "1,2")):
        kinds = sql(db, f"SELECT string_agg(kind::text,',' ORDER BY kind) FROM user_tokens WHERE user_id={key}")
        assert kinds == retained
        expected = "" if key == uid else f"pending-{key}@example.test"
        assert sql(db, f"SELECT pending_email FROM users WHERE id={key}") == expected
        data = call(peer, "/v2/user", token=guard).json()
        assert data["id"] == key and data["email"] == data["username"] + "@example.test"
        assert data.get("pending_email", "") == expected
    print("PASS 334 cancel removes only own pending email and confirmation token, reset and sibling intact")

    direct, refresh = login(peer, owner)
    device, _ = remember(host, direct)
    _, next_cookie = login(host, owner)
    assert sessions(db, uid) == 3
    body = {"old_password": owner["password"], "new_password": uuid4().hex}
    call(host, PASSWORD, data=body, code=401)
    error(host, PASSWORD, 403, 1011, data={**body, "old_password": uuid4().hex}, token=jwt)
    error(host, PASSWORD, 412, 1014, data={**body, "old_password": ""}, token=jwt)
    call(host, PASSWORD, code=422, data={**body, "new_password": "short"}, token=jwt)
    assert sessions(db, uid) == 3 and accounts(call(peer, ACCOUNTS, cookie=device))[uid]
    updated = call(host, PASSWORD, data=body, token=jwt)
    assert updated.json()["message"] == "The password was updated successfully."
    assert sessions(db, uid) == 0 and not accounts(call(peer, ACCOUNTS, cookie=device))
    # .81 only deletes the current sessions. Keep Rust's intentionally
    # stricter reset-link revocation explicit rather than weakening it.
    remaining = sql(db, f"SELECT count(*) FROM user_tokens WHERE user_id={uid} AND kind=1")
    assert remaining == ("1" if previous else "0")
    for origin, cookie in ((host, refresh), (peer, next_cookie)):
        error(origin, REFRESH, 401, 16002, data={}, cookie=cookie)
    error(peer, "/v2/login", 403, 1011, data=owner)
    changed = {**owner, "password": body["new_password"]}
    verified, _ = login(peer, changed)
    assert call(host, "/v2/user", token=verified).json()["id"] == uid
    assert sessions(db, uid) == 1 and sessions(db, other) == 1
    print("PASS 322 old logins and device bindings revoked, pre-existing reset links remaining:", remaining)


def enroll(db, host, peer):
    uid, owner = user(host)
    jwt, _ = login(host, owner)
    other, raw = login(peer, owner)
    device, _ = remember(peer, other)
    proof = {"password": owner["password"]}
    for suffix in ("", "/qrcode"):
        error(host, TOTP + suffix, 412, 1016, token=jwt)
        call(host, TOTP + suffix, code=401)
    error(host, TOTP + "/enroll", 403, 1011, token=jwt, data={"password": uuid4().hex})
    assert sql(db, f"SELECT count(*) FROM totp WHERE user_id={uid}") == "0"
    draft = normalized(call(host, TOTP + "/enroll", token=jwt, data=proof))
    assert not draft["enabled"] and draft["secret"]
    verifier = pyotp.parse_uri(draft["url"])
    assert verifier.secret == draft["secret"]
    error(host, TOTP + "/enroll", 412, 1015, token=jwt, data=proof)
    assert normalized(call(peer, TOTP, token=other)) == draft
    image = call(host, TOTP + "/qrcode", token=jwt)
    assert image.headers["Content-Type"].startswith("image/jpeg")
    assert image.content.startswith(b"\xff\xd8") and image.content.endswith(b"\xff\xd9")
    error(host, TOTP + "/enable", 412, 1017, token=jwt, data={**proof, "passcode": "invalid"})
    assert sessions(db, uid) == 2 and not call(peer, TOTP, token=other).json()["enabled"]
    current = verifier.now()
    call(host, TOTP + "/enable", token=jwt, data={**proof, "passcode": current})
    assert sessions(db, uid) == 0 and not accounts(call(peer, ACCOUNTS, cookie=device))
    error(peer, REFRESH, 401, 16002, data={}, cookie=raw)
    error(host, "/v2/login", 412, 1017, data=owner)
    print("PASS 347 349 350 351 missing setup, password, draft, duplicate, JPEG, invalid and valid activation, logout")
    return uid, owner, verifier, current


def step(active):
    deadline = time.monotonic() + 70
    while any(verifier.now() == prev for _, _, verifier, prev in active):
        if time.monotonic() > deadline:
            raise TimeoutError("No new authenticator passcode")
        time.sleep(.2)


def lifecycle(db, go, rust):
    pairings = ((go, rust), (rust, go))
    active = [enroll(db, *servers) for servers in pairings]
    step(active)
    signed = []
    for i, (host, peer) in enumerate(pairings):
        uid, owner, verifier, _ = active[i]
        current = verifier.now()
        active[i] = uid, owner, verifier, current
        jwt, raw = login(host, {**owner, "totp_passcode": current})
        signed.append((jwt, raw))
        for service in (host, peer):
            setup = call(service, TOTP, token=jwt).json()
            assert setup["enabled"] and not setup.get("url") and not setup.get("secret")
            error(service, TOTP + "/qrcode", 403, 1037, token=jwt)
        proof = {"password": owner["password"]}
        error(host, TOTP + "/disable", 412, 1017, token=jwt, data={**proof, "totp_passcode": ""})
        error(host, TOTP + "/disable", 412, 1039, token=jwt, data={**proof, "totp_passcode": current})
        assert sessions(db, uid) == 1 and call(peer, TOTP, token=jwt).json()["enabled"]
        print("PASS 347 348 351 enabled factor hides secrets, no QR, empty and reused proofs cannot disable")
    step(active)
    for (host, peer), (uid, owner, verifier, _), (jwt, raw) in zip(pairings, active, signed):
        response = call(host, TOTP + "/disable", token=jwt,
                        data={"password": owner["password"], "totp_passcode": verifier.now()})
        assert response.json()["message"] == "TOTP was disabled successfully."
        assert sql(db, f"SELECT count(*) FROM totp WHERE user_id={uid}") == "0"
        assert sessions(db, uid) == 1
        error(peer, TOTP, 412, 1016, token=jwt)
        pair(call(peer, REFRESH, data={}, cookie=raw))
        login(peer, owner)
        print("PASS 348 fresh code disables, retains prior SID and permits peer to refresh and log in")


def main():
    with pair_servers() as (db, _, go, rust):
        for name, host, peer in ((".81", go, rust), ("Rust", rust, go)):
            print("Identity writer", name)
            settings(db, host, peer, previous=host == go)
        lifecycle(db, go, rust)


if __name__ == "__main__":
    main()
