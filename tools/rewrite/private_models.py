"""Production HTTP binary, owner-bound synthetic TLS models, no public API."""

import base64
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
import time
import wave

import requests
from private_fixture import private_peer
from restore import database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

MOCK = Path(__file__).with_name("providers") / "model_peer.py"
DOMAIN = "models.example.invalid"
BASE = "https://" + DOMAIN + ":8443/v1"
SETTINGS = "/ai/settings"
SHARES = "/ai/connection-shares"


def silence():
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        w.writeframes(bytes(3200))
    return dict(audio=base64.b64encode(b.getvalue()).decode(), filename="silence.wav")


def exercise(db, work, host, token, events, mode):
    files = work / "files"
    files.mkdir()
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    reader = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
    assert owner > 0 and reader > 0 and reader != owner
    valid = (work / "ca.crt").read_text()
    chat = dict(id="text", kind="chat", protocol="openai-chat", base_url=BASE)
    audio = dict(id="file", kind="transcription", protocol="openai-transcription", base_url=BASE)
    connections = [
        dict(c, name=c["id"], model="lab-" + c["id"], api_key=token) for c in (chat, audio)
    ]
    rows = [
        dict(
            user_id=owner,
            connection_id=c["id"],
            protocol=c["protocol"],
            base_url=BASE,
            address=host,
            ca_pem=valid,
            allow_shared=c == audio,
        )
        for c in (chat, audio)
    ]
    cfg = dict(connections=connections, assistant="text", cleanup="text", transcription="file")
    sample = silence()
    expected = dict(expected_id="text", text="test input")
    test = dict(connection_id="text")
    upload = dict(sample, connection_id="file")
    for ca in [None, (work / "untrusted.crt").read_text()]:
        rule = dict(rows[0])
        if ca:
            rule["ca_pem"] = ca
        else:
            del rule["ca_pem"]
        with candidate(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps([rule])) as base:
            req, _ = clients(base + "/api", ("mapper",))
            req(SETTINGS, cfg)
            req("/ai/cleanup", expected, status=400)
            assert events() == ["ready"]
    print("PASS unknown and unrelated roots refused before sending HTTP")
    with candidate(
        db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps(rows), SUPERADMIN_IDS=str(owner)
    ) as base:
        _, actor, other = clients(base + "/api", ("mapper", "reader"))

        def call(path, body=None, code=200, who=actor, method=None):
            m = method or ("GET" if body is None else "POST")
            res = who.request(
                m, base + "/api/v2" + path, json=body, timeout=12, allow_redirects=False
            )
            assert res.status_code == code, (m, path, code, res.status_code, events())
            assert (
                token not in res.text and host not in res.text and sample["audio"] not in res.text
            )
            if who is other:
                assert DOMAIN not in res.text
            return res.json() if res.content else None

        before = call(SETTINGS)
        assert all(c.get("has_key") for c in before["connections"])
        assert not call(SETTINGS, who=other).get("connections")
        anon = requests.Session()
        anon.trust_env = False
        for path, body in [
            ("/ai/cleanup", expected),
            ("/ai/models", chat),
            ("/ai/test", test),
            ("/ai/transcribe", dict(upload, cleanup=False)),
        ]:
            call(path, body, 401, anon)
        call("/ai/test", test, 404, other)
        call("/ai/transcribe", dict(upload, cleanup=False), 400, other)
        call("/ai/models", dict(chat, api_key=token), 422, other)
        call("/ai/models", dict(chat, id="draft", api_key=token), 422)
        call("/ai/models", dict(chat, base_url=BASE + "/extra", api_key=token), 422)
        call("/ai/models", dict(chat, protocol="anthropic", api_key=token), 422)
        call("/ai/cleanup", dict(expected, expected_id="different"), 409)
        assert events() == ["ready"]
        print("PASS anonymous, different owner, stale connection, draft, path and protocol refused")
        mode.write_text("redirect")
        call("/ai/models", chat, 502)
        mode.write_text("normal")
        data = call("/ai/models", chat)
        assert (
            set(data["models"]) == {"small", "large"}
            and len(data["models"]) == 2
            and not data["truncated"]
        )
        assert events() == ["ready", "catalog", "catalog"]
        print("PASS SDK-046 catalog de-duplication, pinned SNI/host and no redirects")
        status = call("/ai/test", test)
        assert status["text"] == "ready" and not status.get("warning")
        assert events()[-2:] == ["probe", "complete"]
        probe = call("/ai/test", upload)
        assert probe["text"] == "test input" and events()[-1] == "speech"
        print("PASS SDK-061 two streaming rounds with synthetic tool result and multipart speech")
        result = call("/ai/cleanup", expected)
        assert result["text"] == "Test input." and result["original"] == "test input"
        assert events()[-1] == "cleanup"
        print("PASS SDK-023 cleanup retained original")
        result = call("/ai/transcribe", dict(upload, cleanup=True))
        assert result["text"] == "Test input." and result["original"] == "test input"
        assert events()[-2:] == ["speech", "cleanup"]
        assert call(SETTINGS) == before
        print("PASS SDK-062 transcribe then cleanup, stored connection unchanged")
        for cid in ["text", "file"]:
            version = next(
                c["version"] for c in before["share_controls"] if c["connection_id"] == cid
            )
            command = dict(
                connection_id=cid,
                version=version,
                recipients=[dict(id=reader, username="reader")],
                days=1,
                allow_automations=False,
            )
            control = next(c for c in before["share_controls"] if c["connection_id"] == cid)
            if cid == "text":
                assert control.get("revoke_only") is True
                start = events()
                call(SHARES, command, 403)
                assert not call(SETTINGS, who=other).get("shared_connections")
                assert start == events()
                continue
            assert not control.get("revoke_only")
            assert call(SHARES, command, 201)["added"] == 1
            shared = call(SETTINGS, who=other)["shared_connections"][0]
            assert not {"base_url", "api_key", "speech", "user_id"} & shared.keys()
            key = shared["id"].removeprefix("shared-")
            assert key and key != shared["id"]
            start = events()
            if cid == "file":
                cmd = dict(sample, connection_id=shared["id"], cleanup=False)
                result = call("/ai/transcribe", cmd, who=other)
                assert result["endpoint"] == "shared:" + key and result["text"] == "test input"
                assert events() == start + ["speech"]
                mode.write_text("hold")
                with ThreadPoolExecutor(max_workers=1) as pool:
                    pending = pool.submit(call, "/ai/transcribe", cmd, 409, other)
                    try:
                        for _ in range(120):
                            if events() == start + ["speech", "speech"]:
                                break
                            if pending.done():
                                raise AssertionError("request ended before handshake")
                            time.sleep(0.025)
                        else:
                            raise TimeoutError("speech request not observed")
                        call(SHARES + "/" + key, code=204, method="DELETE")
                    finally:
                        mode.write_text("normal")
                    failure = pending.result()
                    assert "test input" not in str(failure)
                call("/ai/transcribe", cmd, 400, other)
                assert events() == start + ["speech", "speech"]
        assert not call(SETTINGS, who=other).get("shared_connections")
        print(
            "PASS shared off by default, explicit grant redacted, in-flight revoke discards and blocks reuse"
        )
        # Issue a second grant for a reconfiguration scenario. The original
        # revoked id must not become usable when access is granted again.
        assert call(SHARES, command, 201)["added"] == 1
        new_key = call(SETTINGS, who=other)["shared_connections"][0]["id"].removeprefix("shared-")
        assert new_key != key
        call("/ai/transcribe", cmd, 400, other)
    restricted = [dict(r, allow_shared=False) for r in rows]
    with candidate(
        db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps(restricted), SUPERADMIN_IDS=str(owner)
    ) as base:
        req, _, peer = clients(base + "/api", ("mapper", "reader"))
        viewer = req(SETTINGS, who=peer)
        assert not viewer.get("shared_connections") and DOMAIN not in str(viewer)
        controls = req(SETTINGS)["share_controls"]
        owned = next(c for c in controls if c["connection_id"] == "file")
        assert owned["revoke_only"] and owned["count"] == 1
        observed = events()
        cmd["connection_id"] = "shared-" + new_key
        req("/ai/transcribe", cmd, who=peer, status=400)
        req(SHARES, command, status=403)
        req(SHARES + "/" + new_key, method="DELETE", status=204)
        assert events() == observed
        assert all(not c["count"] for c in req(SETTINGS)["share_controls"])
    print("PASS operator restriction hides old grant without preventing revocation")
    with candidate(
        db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps([dict(rows[0], user_id=reader)])
    ) as base:
        req, _ = clients(base + "/api", ("mapper",))
        seen = events()
        req("/ai/cleanup", expected, status=400)
        req("/ai/models", chat, status=422)
        assert events() == seen
    print("PASS owner changed across restart; saved ids cannot follow the old binding")


def main():
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "snapshot"
        restore(db, pg, dump("reference", pg))
        token = secrets.token_hex(32)
        with private_peer(root, DOMAIN, MOCK.read_text(), {"token": token.encode()}) as (
            host,
            events,
            mode,
        ):
            exercise(db, root, host, token, events, mode)


if __name__ == "__main__":
    main()
