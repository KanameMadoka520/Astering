"""Exercise .81 and candidate realtime workflows on disposable loopback sites."""

import argparse
from contextlib import ExitStack
from datetime import datetime, timezone
import os
from pathlib import Path
import re
from secrets import token_urlsafe
import signal
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep

import requests

from access_flow import LIMITS, candidate_with_flags, previous_with_flags
from account_flow import terminate
from browser_env import browser_env
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import Peer, sql


EVENT = "notification.created"


def protocol(origin, legacy):
    api = origin + "/api/v2"
    stage = "login"

    def request(method, path, *, token=None, body=None):
        headers = {"Authorization": "Bearer " + token} if token else {}
        response = http.request(method, api + path, headers=headers, json=body,
                                timeout=8, allow_redirects=False)
        if response.status_code not in (200, 201, 204):
            raise RuntimeError(f"{method} {path.split('?')[0]} returned {response.status_code}")
        return response.json() if response.content else None

    def login(username):
        return request("POST", "/login", body={"username": username, "password": os.environ["LAB_LOGIN"]})["token"]

    def invite(owner, name):
        team = request("POST", "/teams", token=owner, body={"name": name})["id"]
        request("POST", f"/teams/{team}/members", token=owner, body={"username": "reader"})

    def received(peer):
        frame = peer.receive()
        assert frame["event"] == EVENT
        assert frame["data"]["name"] == "team.member.added"
        return frame["data"]["id"]

    def closed(peer, *, rejected_auth=False):
        code = peer.receive().get("closed")
        assert code in ((1000, 1008) if rejected_auth else (1008,)), code
        return code

    try:
        with requests.Session() as http, ExitStack() as stack:
            http.trust_env = False
            def ws():
                return stack.enter_context(Peer(api + "/ws"))

            reader, second_sid, author = login("reader"), login("reader"), login("mapper")
            stage = "pending timeout and authentication"
            idle = ws()
            invalid = ws()
            invalid.send(action="auth", token="invalid")
            assert invalid.receive() == {"error": "invalid_token"}
            inbox, twin, doer, other_sid = ws(), ws(), ws(), ws()
            inbox.send(action="subscribe", event=EVENT)
            assert inbox.receive() == {"error": "auth_required"}
            inbox.listen(reader, EVENT)  # Its ordering barrier also checks invalid-event rejection.
            inbox.auth(reader)
            twin.listen(reader, EVENT)
            doer.listen(author, EVENT)
            other_sid.auth(reader)
            other_sid.send(action="auth", token=second_sid)
            assert other_sid.receive() == {"error": "invalid_token"}
            sid_code = closed(other_sid, rejected_auth=True)
            stage = "delivery and unsubscribe"
            invite(author, "Realtime protocol first team")
            first = received(inbox)
            assert first == received(twin)
            assert doer.receive(0.7) is None
            twin.send(action="unsubscribe", event=EVENT)
            twin.barrier()
            invite(author, "Realtime protocol second team")
            assert received(inbox) != first
            assert twin.receive(0.7) is None
            stage = "session revocation"
            twin.auth(reader)
            request("POST", "/logout", token=reader, body={})
            revoked_codes = (closed(inbox), closed(twin))
            doer.barrier()
            stage = "anonymous timeout"
            assert idle.receive(39) == {"closed": 1008}
    except Exception as error:
        print(f"{'legacy' if legacy else 'candidate'} {stage}: {type(error).__name__}", flush=True)
        raise
    print(f"{'legacy' if legacy else 'candidate'}: authentication, same SID, other SID, unknown event, "
          f"subscribe, unsubscribe, both sockets, doer silence, revocation {revoked_codes} and anonymous "
          f"timeout 1008 passed. Different SID closed with {sid_code}.",
          flush=True)


def legacy_time_fixture(origin, fixture_token):
    # Use the same local-only test seam and fixture as frontend/tests/factories/license.ts.
    now = datetime.now(timezone.utc).isoformat()
    records = [{
        "id": 1,
        "instance_id": "00000000-0000-0000-0000-000000000000",
        "response": '{"valid":true,"features":["time_tracking"],"max_users":0,"expires_at":"2099-01-01T00:00:00Z"}',
        "validated_at": now,
        "created": now,
        "updated": now,
    }]
    with requests.Session() as session:
        session.trust_env = False
        response = session.patch(origin + "/api/v1/test/license_status?truncate=true", json=records,
                                 headers={"Authorization": fixture_token}, timeout=8, allow_redirects=False)
        assert response.status_code in (200, 201), f"Legacy time fixture returned HTTP {response.status_code}"
        features = session.get(origin + "/api/v2/info", timeout=8, allow_redirects=False).json()
        assert "time_tracking" in features["enabled_pro_features"]


def expiry(origin, version):
    # Real server wall clock, same-site HTTP refresh, independent SIDs.
    api = origin + "/api/v2"
    body = {"username": "reader", "password": os.environ["LAB_LOGIN"]}
    with requests.Session() as first, requests.Session() as second:
        first.trust_env = second.trust_env = False
        initial = first.post(api + "/login", json=body, timeout=8, allow_redirects=False)
        assert initial.status_code == 200
        start = monotonic()
        original = second.post(api + "/login", json=body, timeout=8, allow_redirects=False)
        assert original.status_code == 200
        with Peer(api + "/ws") as expires, Peer(api + "/ws") as renews:
            expires.listen(initial.json()["token"], EVENT)
            renews.listen(original.json()["token"], EVENT)
            sleep(5)
            refresh = second.post(api + "/user/token/refresh", json={}, headers={"Origin": origin},
                                  timeout=8, allow_redirects=False)
            assert refresh.status_code == 200, f"Refresh HTTP {refresh.status_code}"
            renewed = refresh.json()["token"]
            assert renewed != original.json()["token"]
            renews.auth(renewed)
            assert expires.receive(20) == {"closed": 1008}
            elapsed = monotonic() - start
            assert 10 < elapsed < 20
            renews.barrier()
            signed_out = second.post(api + "/logout", json={}, headers={"Authorization": "Bearer " + renewed},
                                     timeout=8, allow_redirects=False)
            assert signed_out.ok
            assert renews.receive() == {"closed": 1008}
    print(f"{version}: unrefreshed SID expired after {elapsed:.1f}s; rotated SID stayed subscribed and then closed on logout.",
          flush=True)


def run(version, args, evidence):
    legacy = version == "legacy"
    with database("b") as db, TemporaryDirectory(prefix="a3-realtime-") as temporary:
        work = Path(temporary)
        seed, files = work / "seed", work / "files"
        files.mkdir()
        restore(db, seed, dump("reference", seed))
        seed.unlink()
        if not legacy and sql(db, "SELECT to_regprocedure('astering_realtime_signal()') IS NOT NULL") == "f":
            sql(db, (ROOT / "server/migrations/0004_realtime.up.sql").read_text())
        output = evidence / version
        output.mkdir()
        lab = evidence.parent
        flags = {**LIMITS, "MAILER_ENABLED": "false"}
        if args.suite == "expiry":
            flags["SERVICE_JWTTTLSHORT"] = "14"
        fixture_token = token_urlsafe(24) if legacy and args.suite == "cache" else None
        if fixture_token:
            flags["SERVICE_TESTINGTOKEN"] = fixture_token
        server = previous_with_flags(db, flags) if legacy else candidate_with_flags(db, files, args.bundle, flags)
        with server as (origin, _):
            assert re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", origin)
            if fixture_token:
                legacy_time_fixture(origin, fixture_token)
            if args.suite == "protocol":
                protocol(origin, legacy)
                return 0
            if args.suite == "expiry":
                expiry(origin, version)
                return 0
            env = browser_env(lab, args.engine)
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, REALTIME_VERSION=version,
                       REALTIME_EVIDENCE=str(output), SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
                       ENGINE=args.engine)
            return subprocess.run(["node", f"tests/realtime-{args.suite}.mjs"], cwd=ROOT / "web",
                                  env=env, timeout=220).returncode


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("suite", choices=("protocol", "expiry", "frontend", "cache", "edit"))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"realtime-journey-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    results = [run(version, args, evidence) for version in versions]
    raise SystemExit(any(results))
