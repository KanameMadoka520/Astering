"""Check saved MiMo file transcription settings against an isolated TLS peer."""

from contextlib import closing
import json
import os
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory

from archive_http import cli
from arona_legacy import assert_private_containers
from private_fixture import private_peer
from private_models import BASE, DOMAIN, MOCK, SETTINGS, SHARES, silence
from restore import database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


PEER = Path(__file__).with_name("providers") / "mimo_peer.py"
CONNECTION = "mimo-file"
TRANSCRIBE = "/ai/transcribe"


def exercise(base, owner, reader, recipient, secret, events, mode):
    sample = silence()

    def request(path, body=None, *, who=owner, status=200):
        response = who.request(
            "GET" if body is None else "POST",
            base + "/api/v2" + path,
            json=body,
            allow_redirects=False,
            timeout=10,
        )
        assert secret not in response.text and sample["audio"] not in response.text
        assert response.status_code == status, (path, status, response.status_code, events())
        return response.json()

    connection = dict(
        id=CONNECTION,
        name="MiMo fixture",
        kind="transcription",
        protocol="mimo-asr",
        base_url=BASE,
        model="mimo-v2.5-asr",
        speech={"provider": "mimo", "language": "zh"},
    )
    request(SETTINGS, dict(connections=[dict(connection, api_key=secret)], transcription=CONNECTION))
    saved = request(SETTINGS)
    stored, = saved["connections"]
    assert saved["transcription"] == CONNECTION and stored["id"] == CONNECTION
    assert stored["has_key"] is True and stored.get("non_streaming", False) is False

    upload = dict(sample, connection_id=CONNECTION, cleanup=False)
    assert events() == ["ready"]
    result = request(TRANSCRIBE, upload)
    assert result["text"] == result["original"] == "MiMo fixture transcript."
    assert result["audio_duration_ms"] == 100
    assert 0 < result["first_text_ms"] <= result["elapsed_ms"]
    assert events() == ["ready", "normal stream=true"]
    print("PASS omitted non_streaming sends stream=true and returns at [DONE] before EOF", flush=True)

    mode.write_text("interrupted")
    result = request(TRANSCRIBE, upload, status=400)
    assert result["detail"] == "ai_provider_unavailable"
    assert "text" not in result and "original" not in result
    assert "Unconfirmed fixture transcript" not in json.dumps(result)
    assert events() == ["ready", "normal stream=true", "interrupted stream=true"]
    print("PASS a clean EOF without a completion marker does not return provisional text", flush=True)

    mode.write_text("json")
    request(SETTINGS, dict(connections=[dict(connection, non_streaming=True)], transcription=CONNECTION))
    saved = request(SETTINGS)
    stored, = saved["connections"]
    assert stored["non_streaming"] is True and stored["has_key"] is True
    result = request(TRANSCRIBE, upload)
    assert result["text"] == result["original"] == "MiMo fixture transcript."
    assert result.get("first_text_ms", 0) == 0
    assert result["audio_duration_ms"] == 100
    assert events()[-1] == "json stream=false"
    print("PASS saved non_streaming sends stream=false and accepts JSON with the retained key", flush=True)

    assert not request(SETTINGS, who=reader).get("shared_connections")
    control, = saved["share_controls"]
    assert control["connection_id"] == CONNECTION and not control.get("revoke_only")
    grant = request(
        SHARES,
        dict(
            connection_id=CONNECTION,
            version=control["version"],
            recipients=[dict(id=recipient, username="reader")],
            days=1,
            allow_automations=False,
        ),
        status=201,
    )
    assert grant["added"] == 1
    shared, = request(SETTINGS, who=reader)["shared_connections"]
    assert shared["id"].startswith("shared-") and shared["non_streaming"] is True
    assert not {"base_url", "api_key", "speech"} & shared.keys()
    mode.write_text("shared")
    result = request(TRANSCRIBE, dict(upload, connection_id=shared["id"]), who=reader)
    assert result["text"] == result["original"] == "MiMo fixture transcript."
    assert result["endpoint"] == "shared:" + shared["id"].removeprefix("shared-")
    assert events() == [
        "ready",
        "normal stream=true",
        "interrupted stream=true",
        "json stream=false",
        "shared stream=false",
    ]
    print("PASS the recipient's reference uses the owner's saved non-streaming setting", flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory(prefix="a3-mimo-transcribe-") as temporary, database("a") as db:
        root = Path(temporary)
        files = root / "files"
        files.mkdir()
        seed = root / "seed"
        restore(db, seed, dump("reference", seed))
        seed.unlink()
        cli(db, files, "migrate", "up")
        owner_id = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        recipient = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
        assert owner_id > 0 and recipient > 0 and owner_id != recipient
        secret = token_hex(32)
        documents = {"token": secret.encode(), "common": MOCK.read_bytes()}
        with private_peer(root, DOMAIN, PEER.read_text(), documents) as (address, events, mode):
            assert_private_containers(root / "peer")
            upstream = dict(
                user_id=owner_id,
                connection_id=CONNECTION,
                protocol="mimo-asr",
                base_url=BASE,
                address=address,
                ca_pem=(root / "ca.crt").read_text(),
                allow_shared=True,
            )
            with candidate(
                db,
                files,
                MODEL_PRIVATE_UPSTREAMS=json.dumps([upstream]),
                SUPERADMIN_IDS=str(owner_id),
                MAILER_ENABLED="false",
                WEBHOOKS_ENABLED="false",
            ) as base:
                _, owner, reader = clients(base + "/api", ("mapper", "reader"))
                with closing(owner), closing(reader):
                    exercise(base, owner, reader, recipient, secret, events, mode)


if __name__ == "__main__":
    main()
