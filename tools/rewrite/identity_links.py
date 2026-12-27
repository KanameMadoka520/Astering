"""Settings links from a TLS-only isolated OIDC peer, through .81 and Rust."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from identity_contract import call, error, pair
from oidc_legacy import legacy
from oidc_tls import CALLBACK, DOMAIN, ISSUER, MOCK, REDIRECT, fixture, image, settings
from private_fixture import private_peer
from restore import database, dump, restore, verify_lab
from traffic_http import candidate

GENERAL = "/v2/user/settings/general"
TOTP = "/v2/user/settings/totp"
LINKS = {"个人资料": ISSUER + "/preferences", "Account": ISSUER + "/devices"}


def login(base, code):
    assert CALLBACK.startswith("/api/")
    reply = call(base + "/api", CALLBACK[4:], data={"code": code, "redirect_url": REDIRECT})
    return pair(reply)[0]


def check(base, token, links):
    host = base + "/api"
    profile = call(host, "/v2/user", token=token).json()
    assert profile["settings"]["extra_settings_links"] == links
    current = call(host, GENERAL, token=token).json()
    assert current["extra_settings_links"] == links
    for endpoint in (TOTP, TOTP + "/qrcode"):
        error(host, endpoint, 412, 1021, token=token)
    for endpoint, body in (("enroll", {}), ("enable", {"passcode": "invalid"}),
                           ("disable", {"totp_passcode": "invalid"})):
        error(host, TOTP + "/" + endpoint, 412, 1021, token=token, data={"password": "no-local", **body})
    return profile["id"]


def run(db, root, fix, host, events):
    files = root / "uploads"
    files.mkdir()
    with legacy(db, root, files, fix, host) as old:
        original = login(old, "legacy")
        uid = check(old, original, LINKS)
        print("PASS 337 347-351 .81 provider-managed links and no local factor access")
    with candidate(db, files, **settings(fix, root, host)) as app:
        assert check(app, original, LINKS) == uid
        renewed = login(app, "legacy")
        assert check(app, renewed, LINKS) == uid
        host_api = app + "/api"
        current = call(host_api, GENERAL, token=renewed).json()
        current["extra_settings_links"] = {"forged": "https://other.invalid/private"}
        call(host_api, GENERAL, token=renewed, method="PUT", data=current)
        call(host_api, GENERAL, token=renewed, method="PATCH", data={"extra_settings_links": {}}, code=304)
        call(host_api, GENERAL, token=renewed, method="PATCH",
             data={"extra_settings_links": None, "timezone": "Asia/Shanghai"})
        assert call(host_api, GENERAL, token=renewed).json()["timezone"] == "Asia/Shanghai"
        assert check(app, renewed, LINKS) == uid
        print("PASS 337 347-351 Rust resumes .81 links and rejects local TOTP, settings PUT/PATCH cannot replace links")
        # A different verified subject has no authority over the first subject.
        other = login(app, "parallel_missing")
        assert check(app, other, {"Safe": ISSUER + "/help"}) != uid
        assert check(app, renewed, LINKS) == uid
        assert "unexpected" not in events() and "portrait" not in events()
        print("PASS 337 unrelated issuer subject, unsafe protocols and non-string entries excluded, no link fetch")
    with legacy(db, root, files, fix, host) as old:
        assert check(old, renewed, LINKS) == uid
        assert check(old, other, {"Safe": ISSUER + "/help"}) != uid
        print("PASS 337 .81 reads both accounts after Rust reauthentication and rollback")


def main():
    if not __debug__:
        raise RuntimeError("Enable assertions")
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        fix = fixture()
        for code, values in (
            ("legacy", LINKS),
            ("parallel_missing", {"Safe": ISSUER + "/help", "Bad": "javascript:void(0)", "Nil": None}),
        ):
            token = fix["grants"][code]["access_token"]
            fix["userinfo"][token]["extra_settings_links"] = values
        docs = dict(image=image(), settings=json.dumps(fix).encode())
        with private_peer(root, DOMAIN, MOCK, docs) as (host, events, _):
            run(db, root, fix, host, events)


if __name__ == "__main__":
    main()
