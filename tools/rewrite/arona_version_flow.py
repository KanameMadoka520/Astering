"""Isolated speech binding checks across personal connection target changes."""

import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
from secrets import token_hex
import sys
from tempfile import TemporaryDirectory
import time

from archive_http import cli
from arona_legacy import assert_private_containers
from private_fixture import private_peer
from private_models import BASE, DOMAIN, SETTINGS, SHARES
from private_models_ui import same_origin
from private_realtime import CHECKSUM, PACKAGE, PEER, TEXT, check_stream, pcm, sample, wire
from restore import database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

CHANGED_DOMAIN = "second-speech.example.invalid"
CONNECTION = "speech"


@contextmanager
def endpoint(db, work, files, domain, account, key, wheel):
    work.mkdir()
    program = PEER.read_text()
    original = f'HOST = "{DOMAIN}:8443"'
    assert program.count(original) == 1
    program = program.replace(original, f'HOST = "{domain}:8443"')
    base = BASE.replace(DOMAIN, domain)
    with private_peer(work, domain, program, {"token": key.encode(), "library": wheel}) as peer:
        assert_private_containers(work / "peer")
        rule = dict(user_id=account, connection_id=CONNECTION, base_url=base,
                    protocol="openai-realtime", address=peer[0], ca_pem=(work / "ca.crt").read_text(),
                    allow_shared=True)
        with candidate(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps([rule]), SUPERADMIN_IDS=str(account),
                       **same_origin()) as site:
            req, actor, other = clients(site + "/api", ("mapper", "reader"))
            try:
                # The .81 directory is field-for-field compatible unless a new
                # client explicitly requests per-account speech bindings.
                for client in (actor, other):
                    client.headers["X-Astering-Speech-Binding"] = "1"
                config = dict(id=CONNECTION, kind="transcription", protocol=rule["protocol"],
                              name="Synthetic connection", model="gpt-live-transcribe", base_url=base, api_key=key)
                req(SETTINGS, dict(connections=[config], transcription=CONNECTION))
                yield site, req, actor, other, peer[1], config
            finally:
                actor.close()
                other.close()


def receive(ws, kind):
    frame = json.loads(ws.recv(timeout=9))
    assert frame["type"] == kind, (kind, frame["type"], frame.get("code"))
    return frame


def binding(req, actor):
    choices = req("/ai/navigation/options")
    assert choices["default_speech"] == CONNECTION
    assert len(choices["speech"]) == 1
    assert choices["speech"][0]["id"] == CONNECTION
    version = choices["speech"][0]["connection_version"]
    assert len(version) == 64
    directory = req("/notes/live-connections")
    assert version == directory[0]["connection_version"]

    def strip(row):
        return {k: v for k, v in row.items() if k != "connection_version"}

    for mode in (None, "0", "2", "1, 0"):
        if mode is None:
            actor.headers.pop("X-Astering-Speech-Binding", None)
        else:
            actor.headers["X-Astering-Speech-Binding"] = mode
        legacy = req("/ai/navigation/options")
        # All existing fields, including default, permissions and endpoint,
        # must be equivalent. Only the opt-in binding may differ.
        assert legacy == dict(choices, speech=[strip(row) for row in choices["speech"]])
        assert req("/notes/live-connections") == [strip(row) for row in directory]
    actor.headers["X-Astering-Speech-Binding"] = "1"
    return version


def stream(site, actor, version, **extra):
    with wire(site, actor, CONNECTION, connection_version=version, **extra) as ws:
        assert receive(ws, "ready")["sample_rate"] == 24000
        ws.send(pcm(24000))
        ws.send('{"action":"stop"}')
        receive(ws, "transcript")
        assert receive(ws, "transcript")["text"] == TEXT
        receive(ws, "done")


def reject(site, actor, version, **extra):
    with wire(site, actor, CONNECTION, connection_version=version, **extra) as ws:
        assert receive(ws, "error")["code"] == "connection"


def commits(events):
    return [int(row.split()[-1]) for row in events() if row.startswith("commit openai ")]


def expire_grant(db, site, req, other, events):
    recipient = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
    control, = req(SETTINGS)["share_controls"]
    req(SHARES, dict(connection_id=CONNECTION, version=control["version"],
                     recipients=[dict(id=recipient, username="reader")], days=1, allow_automations=False), status=201)
    chosen, = req("/ai/navigation/options", who=other)["speech"]
    assert chosen["id"].startswith("shared-")
    version = chosen["connection_version"]
    sql(db, f"UPDATE ai_connection_shares SET expires_at=(now() AT TIME ZONE 'UTC') + interval '2 seconds' "
            f"WHERE recipient_id={recipient}")
    assert req("/ai/navigation/options", who=other)["speech"]
    before = len(events())
    until = time.monotonic() + 5
    while req("/ai/navigation/options", who=other)["speech"] and time.monotonic() < until:
        time.sleep(0.2)
    assert not req("/ai/navigation/options", who=other)["speech"]
    with wire(site, other, chosen["id"], connection_version=version) as ws:
        assert receive(ws, "error")["code"] == "connection"
    assert len(events()) == before
    print("PASS a previously listed share reaches its actual expiry and its stale selection sends no audio")


def exercise(db, work, key, wheel, baseline):
    files = work / "files"
    files.mkdir()
    cli(db, files, "migrate", "up")
    account = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    with endpoint(db, work / "first", files, DOMAIN, account, key, wheel) as first:
        site, req, actor, _, events, config = first
        note = req("/notes", {"title": "Saved note", "content": "Keep this"}, status=201)
        if baseline:
            stale = None
            check_stream(site, actor, CONNECTION, receive)
        else:
            stale = binding(req, actor)
            req(SETTINGS, dict(connections=[dict(config, name="Retitled")], transcription=CONNECTION))
            assert binding(req, actor) == stale
            stream(site, actor, stale, follow_default=True)
        assert events().count("handshake openai") == 1

    with endpoint(db, work / "second", files, CHANGED_DOMAIN, account, key, wheel) as second:
        site, req, actor, other, events, config = second
        upload = dict(sample(24000), connection_id=CONNECTION, cleanup=False)
        command = dict(source="personal", connection_id=CONNECTION, audio=upload["audio"])
        if baseline:
            assert req("/ai/navigation/options")["speech"][0]["model"] == config["model"]
            check_stream(site, actor, CONNECTION, receive)
            assert req("/ai/transcribe", upload)["text"] == TEXT
            assert events().count("handshake openai") == 2
            assert len(commits(events)) == 2 and sum(commits(events)) > 24000
            print("REPRO prior directory selection reached the replacement TLS peer with the same id and model")
            return

        fresh = binding(req, actor)
        assert fresh != stale
        reject(site, actor, stale, follow_default=True)
        reject(site, actor, stale, navigation=True, action="commands")
        reject(site, actor, stale, note_id=note["id"])
        reject(site, other, fresh)
        req("/ai/transcribe", dict(upload, connection_version=stale, follow_default=True), status=409)
        req("/ai/navigation/transcribe", dict(command, connection_version=stale), status=409)
        assert events() == ["ready"]
        assert req(f"/notes/{note['id']}")["content"] == "Keep this"
        print("PASS same-id same-model replacement rejects stale WebSocket and HTTP before any provider contact")

        stream(site, actor, fresh, follow_default=True)
        assert req("/ai/transcribe", dict(upload, connection_version=fresh, follow_default=True))["text"] == TEXT
        assert req("/ai/navigation/transcribe", dict(command, connection_version=fresh))["text"] == TEXT
        assert events().count("handshake openai") == 3
        with wire(site, actor, CONNECTION, note_id=note["id"], connection_version=fresh) as ws:
            receive(ws, "ready")
            ws.send(pcm(24000))
            ws.send('{"action":"stop"}')
            receive(ws, "partial")
            assert receive(ws, "segment")["segment"]["text"] == TEXT
            receive(ws, "done")
        check_stream(site, actor, CONNECTION, receive)
        assert events().count("handshake openai") == 5
        assert len(commits(events)) == 5 and min(commits(events)) > 10000
        print("PASS explicit fresh selection and legacy omitted version deliver synthetic audio to the authorized peer")

        with wire(site, actor, CONNECTION, connection_version=fresh, follow_default=True) as ws:
            receive(ws, "ready")
            ws.send(pcm(24000))
            req(SETTINGS, dict(connections=[config], transcription=""))
            assert receive(ws, "error")["code"] == "authentication"
        reject(site, actor, fresh, follow_default=True)
        req("/ai/transcribe", dict(upload, connection_version=fresh, follow_default=True), status=409)
        assert events().count("handshake openai") == 6 and len(commits(events)) == 5
        stream(site, actor, fresh)
        print("PASS clearing the default stops inherited capture and new starts; an explicit personal selection still works")
        expire_grant(db, site, req, other, events)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", action="store_true", help="demonstrate the prior id-only transport")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"])
    wheel = (lab / PACKAGE).read_bytes()
    assert sha256(wheel).hexdigest() == CHECKSUM
    sys.path.insert(0, str(lab / PACKAGE))
    with TemporaryDirectory(prefix="a3-speech-version-") as temporary, database("b") as db:
        work = Path(temporary)
        archive = work / "archive"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        exercise(db, work, token_hex(24), wheel, args.baseline)
