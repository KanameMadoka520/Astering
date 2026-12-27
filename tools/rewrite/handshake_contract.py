"""Cross-version sessions, private OpenID and native handoff on disposable .81 data."""
from base64 import urlsafe_b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
import time
from urllib.parse import parse_qs, urlsplit

import requests

from identity_contract import LIMITS, login, pair, pair_servers, sessions, user
from oidc_legacy import legacy
from oidc_tls import CALLBACK, DOMAIN, ISSUER, MOCK, REDIRECT, fixture, image, settings
from private_fixture import private_peer
from record_contention import compete
from recovery_contract import request
from restore import database, dump, lab, restore, verify_lab
from traffic_http import candidate, sql

AUTHORIZE = "/oauth/authorize"
EXCHANGE = "/oauth/token"
REFRESH = "/user/token/refresh"
RENEW = "/user/token"


def post(host, version, path, data=None, token=None, status=200, error=None, cookie=None):
    response = request(host, path, data, token, version=version, code=status, cookie=cookie)
    if path.startswith(("/oauth", "/auth", "/login", "/user/token")) or path.endswith("logout"):
        assert "no-store" in response.headers.get("Cache-Control", "")
    if error is not None:
        assert response.json().get("code") == error
    if response.status_code >= 400 or path in (AUTHORIZE, EXCHANGE, RENEW):
        assert "Set-Cookie" not in response.headers
    if response.status_code == 200:
        assert ("$schema" in response.json()) == (version == 2)
    return response


def account(host, token, uid):
    assert request(host, "/user", token=token, method="GET").json()["id"] == uid


def logout(host, version, token, status=200):
    route = "/user/logout" if version == 1 else "/logout"
    response = post(host, version, route, token=token, status=status)
    if status == 200:
        assert response.json()["message"]
        rows = response.raw.headers.getlist("Set-Cookie")
        assert len(rows) == 2 and all("HttpOnly" in row and "Max-Age=0" in row for row in rows)
        assert all(any(f"/api/v{v}{REFRESH}" in row for row in rows) for v in (1, 2))
    return response


def gone(host, access, refresh):
    request(host, "/user", token=access, method="GET", code=401)
    post(host, 2, REFRESH, cookie=refresh, status=401)


def browser(db, host, peer, old):
    uid, details = user(host)
    other, _ = login(peer, details)
    for version in (1, 2):
        login_args = dict(details, username=details["username"] + "@example.test", long_token=True,
                          totp_passcode=None, **{"$schema": 23})
        if version == 1:
            login_args["extension"] = True
        token, cookie = pair(post(host, version, "/login", login_args))
        account(peer, token, uid)
        assert sql(db, f"SELECT count(*) FROM sessions WHERE user_id={uid} AND is_long_session") == "1"
        assert "oidc_logout_url" not in logout(peer, version, token).json()
        gone(host, token, cookie)
        logout(host, version, token, 401)
        assert sessions(db, uid) == 1
        account(host, other, uid)
        for invalid in ([1], dict(details, long_token=1), dict(details, password=12)):
            post(host, version, "/login", invalid, status=400 if version == 1 else 422)
        if version == 2:
            # .81's unknown-field detail echoed even the password. Check
            # this difference in memory, never log the submitted value.
            invalid = request(host, "/login", dict(details, extension=True), code=422,
                              echoed=("password",) if host == old else ())
            assert "no-store" in invalid.headers["Cache-Control"] and "Set-Cookie" not in invalid.headers
        for invalid in ({}, dict(details, password=None), dict(details, username=None)):
            post(host, version, "/login", invalid, status=400, error=1004)
        post(host, version, "/login", dict(details, password="invalid"), status=403, error=1011)
        for flag, code in ((1, 1012), (2, 1020), (3, 1040)):
            sql(db, f"UPDATE users SET status={flag} WHERE id={uid}")
            post(host, version, "/login", details, status=412, error=code)
        sql(db, f"UPDATE users SET status=0 WHERE id={uid}")
        assert sessions(db, uid) == 1
    print("PASS 107 108 v1/v2 email login, cookie clearing, sibling SID and failed login isolation")


def native():
    verifier = secrets.token_urlsafe(34)
    challenge = urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("=")
    fields = dict(response_type="code", client_id="synthetic", redirect_uri="astering-desktop://callback",
                  code_challenge_method="S256", code_challenge=challenge, state=None)
    return fields, verifier


def grant(host, version, token):
    fields, verifier = native()
    extra = {"$schema": "test"} if version == 2 else {"extension": 1}
    permit = post(host, version, AUTHORIZE, fields | extra, token).json()
    assert not permit["state"] and permit["redirect_uri"] == fields["redirect_uri"]
    return dict(grant_type="authorization_code", code=permit["code"], code_verifier=verifier,
                client_id=fields["client_id"], redirect_uri=permit["redirect_uri"])


def form(host, version, fields, status=200):
    with requests.Session() as client:
        client.trust_env = False
        reply = client.post(host+f"/v{version}"+EXCHANGE, data=fields, allow_redirects=False, timeout=15)
    assert reply.status_code == status, (version, status, reply.status_code)
    assert "no-store" in reply.headers["Cache-Control"] and "Set-Cookie" not in reply.headers
    return reply.json()


def oauth(db, host, peer, old, cached):
    uid, details = user(host)
    token, cookie = login(host, details)
    fields, _ = native()
    for version in (1, 2):
        for path, data in ((AUTHORIZE, dict(fields, state=2)), (EXCHANGE, {"grant_type": 2})):
            for invalid in (data, [1]):
                post(host, version, path, invalid, token, 400 if version == 1 else 422)
            if version == 2:
                post(host, version, path, {"extra": True}, token, 422)
        post(host, version, EXCHANGE, {"grant_type": None}, status=400, error=17007)
        post(host, version, EXCHANGE, {"grant_type": "refresh_token"}, status=401, error=16002, cookie=cookie)
        code = grant(host, version, token)
        extra = {"$schema": "test"} if version == 2 else {"extension": 1}
        native_tokens = post(peer, version, EXCHANGE, code | extra).json()
        assert native_tokens["token_type"] == "bearer" and native_tokens["expires_in"] > 0
        account(host, native_tokens["access_token"], uid)
        post(peer, version, EXCHANGE, code, status=400, error=17004)
        refresh = dict(grant_type="refresh_token", refresh_token=native_tokens["refresh_token"])
        current = form(host, version, refresh)
        assert current["refresh_token"] != native_tokens["refresh_token"]
        account(peer, current["access_token"], uid)
        post(peer, version, EXCHANGE, refresh, status=401)
        logout(host, version, current["access_token"])
        prior = native_tokens["access_token"]
        request(host, "/user", token=prior, method="GET", code=401)
        if peer == old:
            # .81 caches a positive SID lookup in its own memory for 30s.
            # Only that previously warmed read may lag. Both refresh
            # endpoints and Rust must see the revocation immediately.
            result = request(old, "/user", token=prior, method="GET", code=None)
            if result.status_code == 200:
                assert result.json()["id"] == uid
                cached.append((prior, time.monotonic() + 31))
            else:
                assert result.status_code == 401
        else:
            request(peer, "/user", token=prior, method="GET", code=401)
        post(peer, version, EXCHANGE, dict(refresh, refresh_token=current["refresh_token"]), status=401)
        assert sessions(db, uid) == 1
    pair(post(peer, 2, REFRESH, cookie=cookie))
    print("PASS 150 151 108 native grant in both API versions, refresh and logout preserve browser session")


def shares(db, host, peer, old):
    uid, owner = user(host)
    token, cookie = login(host, owner)
    project = request(host, "/projects", {"title": "Visitors"}, token, code=201).json()["id"]
    path = f"/projects/{project}"
    for version in (1, 2):
        share = request(host, path+"/shares", {"name": "Temporary", "permission": 1}, token, code=201).json()
        guest = request(host, "/shares/"+share["hash"]+"/auth", {}).json()["token"]
        post(host, version, RENEW, status=401)
        post(host, version, RENEW, token=token, status=400)
        post(host, version, AUTHORIZE, native()[0], guest, 403, 1023)
        renewed = post(host, version, RENEW, token=guest).json()["token"]
        sql(db, f"""UPDATE link_shares SET permission=0 WHERE id={share["id"]}""")
        latest = post(peer, version, RENEW, token=renewed).json()["token"]
        for side in (host, peer):
            profile = request(side, path, token=latest, method="GET").json()
            assert profile["max_permission"] == 0
            request(side, path+"/tasks", {"title": "Not permitted"}, latest, code=403)
        route = "/user/logout" if version == 1 else "/logout"
        out = post(host, version, route, token=latest, cookie=cookie)
        assert len(out.raw.headers.getlist("Set-Cookie")) == (2 if host == old else 0)
        assert "oidc_logout_url" not in out.json()
        assert sessions(db, uid) == 1
        request(peer, path+"/shares/"+str(share["id"]), token=token, method="DELETE", code=204)
        for side in (host, peer):
            status, code = (404, 3006) if version == 1 else (401, None) if side == old else (400, 13003)
            post(side, version, RENEW, token=latest, status=status, error=code)
    pair(post(peer, 2, REFRESH, cookie=cookie))
    print("PASS 363 108 150 renewed share uses current role, cannot authorize, logout isolated, removal final")


def transactions(db, files, old, left):
    uid, details = user(old)
    owner, cookie = login(old, details)
    grant_request = grant(old, 2, owner)
    for version in (1, 2):
        form(left, version, [*grant_request.items(), ("code", grant_request["code"])], 400)
        post(left, version, AUTHORIZE, dict(native()[0], client_id=None), owner, 400, 17001)
    # Fail late, after a handler has issued credentials but before the
    # database can commit. No stale cookie or token may escape the failure.
    sql(db, """CREATE FUNCTION reject_test_sid() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$ LANGUAGE plpgsql;
        CREATE CONSTRAINT TRIGGER reject_test_sid AFTER INSERT OR DELETE ON sessions
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_test_sid()""")
    try:
        for path, body in (("/login", details), (EXCHANGE, grant_request)):
            reply = post(left, 2, path, body, status=500)
            assert not {"token", "access_token", "refresh_token"}.intersection(reply.json())
        logout(left, 2, owner, 500)
        account(old, owner, uid)
        assert sessions(db, uid) == 1
        assert sql(db, f"SELECT count(*) FROM oauth_codes WHERE user_id={uid}") == "1"
    finally:
        sql(db, "DROP TRIGGER reject_test_sid ON sessions; DROP FUNCTION reject_test_sid()")
    print("PASS 107 108 151 deferred rollback keeps original SID and grant, no partial cookies or tokens")
    with candidate(db, files, **LIMITS) as second, ThreadPoolExecutor(2) as pool:
        right = second + "/api"
        replies = compete(pool, lambda: post(left, 1, EXCHANGE, grant_request, status=None),
                          lambda: post(right, 2, EXCHANGE, grant_request, status=None))
        assert sorted(r.status_code for r in replies) == [200, 400]
        issued = next(r.json() for r in replies if r.status_code == 200)
        account(old, issued["access_token"], uid)
        refresh = dict(grant_type="refresh_token", refresh_token=issued["refresh_token"])
        answers = compete(pool, lambda: post(left, 1, EXCHANGE, refresh, status=None),
                          lambda: post(right, 2, EXCHANGE, refresh, status=None))
        assert sorted(r.status_code for r in answers) == [200, 401]
        current = next(r.json() for r in answers if r.status_code == 200)
        account(old, current["access_token"], uid)
        for _ in range(3):
            out, another = compete(pool, lambda: logout(left, 1, owner),
                                   lambda: post(right, 2, REFRESH, cookie=cookie, status=None))
            assert out.status_code == 200 and another.status_code in (200, 401)
            if another.status_code == 200:
                gone(right, *pair(another))
            gone(right, owner, cookie)
            post(old, 2, REFRESH, cookie=cookie, status=401)
            assert sessions(db, uid) == 1
            owner, cookie = login(old, details)
        account(right, current["access_token"], uid)
        assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
        print("PASS 108 150 151 two nodes, one redemption, one rotation and three logout races")


def openid():
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "state"
        restore(db, pg, dump("reference", pg))
        files = root / "uploads"
        files.mkdir()
        fix = fixture()
        documents = dict(image=image(), settings=json.dumps(fix).encode())
        with private_peer(root, DOMAIN, MOCK, documents) as (host, events, _), \
                legacy(db, root, files, fix, host) as old, \
                candidate(db, files, **settings(fix, root, host)) as new:
            path = CALLBACK.removeprefix("/api/v2")
            fields = dict(code="legacy", redirect_url=REDIRECT, scope="openid", totp_passcode=None)
            args = dict(client_id=["test-internal"], id_token_hint=[fix["grants"]["legacy"]["id_token"]],
                        post_logout_redirect_uri=[lab["ORIGIN"]+"/"])
            for start, finish in ((old+"/api", new+"/api"), (new+"/api", old+"/api")):
                for version in (1, 2):
                    extension = {"extension": 1} if version == 1 else {"$schema": 23}
                    token, cookie = pair(post(start, version, path, fields | extension))
                    uid = int(sql(db, f"SELECT id FROM users WHERE issuer='{ISSUER}'"))
                    account(finish, token, uid)
                    result = logout(finish, version, token)
                    endpoint = result.json()["oidc_logout_url"]
                    assert endpoint.startswith(ISSUER + "/end?")
                    assert parse_qs(urlsplit(endpoint).query) == args
                    gone(start, token, cookie)
                    before = events().count("exchange")
                    for invalid in ([1], dict(fields, scope=42)):
                        post(start, version, path, invalid, status=400 if version == 1 else 422,
                             error=15001 if version == 1 else None)
                    if version == 2:
                        post(start, version, path, dict(fields, extension=1), status=422)
                    assert events().count("exchange") == before and not sessions(db, uid)
                print("PASS 063 108 private TLS, v1/v2 peer logout with correct provider hint and no invalid exchange")
            assert "unexpected" not in events() and "portrait" not in events()


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with pair_servers() as (db, files, old, new):
        cached = []
        for host, peer in ((old, new), (new, old)):
            print("Checking", ".81 -> Rust" if host == old else "Rust -> .81")
            browser(db, host, peer, old)
            oauth(db, host, peer, old, cached)
            shares(db, host, peer, old)
        transactions(db, files, old, new)
        for token, deadline in cached:
            time.sleep(max(0, deadline - time.monotonic()))
            request(old, "/user", token=token, method="GET", code=401)
        print("PASS 108 cached .81 profile reads rejected after TTL, warm hits", len(cached))
    openid()
