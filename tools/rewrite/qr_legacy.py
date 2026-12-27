"""Enroll TOTP with maximum-length names in both directions on a disposable DB."""
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from uuid import uuid4
import os
import time

import pyotp

from restore import database, dump, lab, new, old, restore, verify_lab
from traffic_http import sql

call = lab["call"]
TOTP = "/v2/user/settings/totp"


def register(host, name):
    password = uuid4().hex
    email = f"q{uuid4().hex}@example.test"
    user = call(host, "/v2/register", code=201, data={
        "username": name, "email": email, "password": password
    }).json()
    session = call(host, "/v2/login", data={"username": email, "password": password})
    assert user["username"] == name
    return user["id"], session, password


def exercise(db, legacy, rust, name, from_old):
    uid, session, password = register(rust, name)
    token, cookie = lab["pair"](session)
    assert type(uid) is int and uid > 0
    enroll, confirm = (legacy, rust) if from_old else (rust, legacy)
    proof = {"password": password}
    original = call(enroll, TOTP + "/enroll", data=proof, token=token).json()
    presented = call(rust, TOTP, token=token).json()
    assert not presented["enabled"] and presented["secret"] == original["secret"]
    url = presented["url"]
    assert urlsplit(url).query == urlsplit(original["url"]).query
    assert len(url) <= 224
    if from_old:
        assert len(original["url"]) > 224 and url != original["url"]
    else:
        assert url == original["url"]
    clock = pyotp.parse_uri(url)
    assert clock.issuer == "Astering" and clock.secret == original["secret"]
    prefix, _, suffix = clock.name.rpartition("-uid-")
    assert prefix and name.startswith(prefix) and suffix == str(uid)
    # Reading an old enrollment in Rust must not rewrite its persisted URI.
    assert call(legacy, TOTP, token=token).json()["url"] == original["url"]
    for host in ([rust] if from_old else [rust, legacy]):
        qr = call(host, TOTP + "/qrcode", token=token)
        assert qr.headers["Content-Type"].startswith("image/jpeg")
        assert qr.content.startswith(b"\xff\xd8") and qr.content.endswith(b"\xff\xd9")
    call(confirm, TOTP + "/enable", token=token, data={**proof, "passcode": clock.now()})
    assert sql(db, f"SELECT count(*) FROM sessions WHERE user_id={uid}") == "0"
    call(rust, "/v2/user", token=token, code=401)
    for host in (legacy, rust):
        call(host, "/v2/user/token/refresh", cookie=cookie, data={}, code=401)
    # .81 caches a positive SID for 30 s. It can only invalidate its own
    # hot entry. Require immediate rejection on the new service above, then
    # check when a pre-existing .81 process must reject it as well.
    if from_old:
        time.sleep(31)
    call(legacy, "/v2/user", token=token, code=401)


def main():
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        with old(db, files) as legacy, new(db, files, enable_registration=True) as rust:
            exercise(db, legacy, rust, "🪐" * 250, True)
            print("PASS Rust scans a legacy 250-character draft, retains its original key and accepts activation")
            exercise(db, legacy, rust, "星" * 250, False)
            print("PASS .81 reads a compact Rust enrollment and activates it, revoking the old login")


if __name__ == "__main__":
    main()
