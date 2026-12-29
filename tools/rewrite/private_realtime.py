"""Production WSS speech transports, real sign-ins and isolated TLS recognizers."""

import base64
from contextlib import contextmanager
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import secrets
import struct
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4
import wave

from private_fixture import private_peer
from private_models import BASE, DOMAIN, SETTINGS, SHARES
from private_models_ui import same_origin
from restore import database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

PACKAGE = "websockets-15.0.1-py3-none-any.whl"
CHECKSUM = "f7a866fbc1e97b5c617ee4116daaa09b722101d4a3c170c787450ba409f9736f"
PEER = Path(__file__).with_name("providers") / "recognizer_peer.py"
TEXT = "星图 meeting"


def pcm(rate):
    # 300 ms of changing, synthetic PCM16. No microphone or local audio files.
    return b"".join(struct.pack("<h", (i * 371 % 13001) - 6500) for i in range(rate * 3 // 10))


def sample(rate):
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        file.writeframes(pcm(rate))
    return dict(audio=base64.b64encode(out.getvalue()).decode(), filename="sample.wav")


@contextmanager
def wire(site, client, connection, action="start", **extra):
    from websockets.sync.client import connect

    path = "/notes/live" if "note_id" in extra else "/ai/speech/live"
    target = site.replace("http://", "ws://", 1) + "/api/v2" + path
    token = client.headers["Authorization"].removeprefix("Bearer ")
    with connect(
        target, origin=site, proxy=None, compression=None, open_timeout=5, close_timeout=1
    ) as socket:
        socket.send(json.dumps(dict(token=token, action=action, connection_id=connection, **extra)))
        yield socket


def check_stream(site, client, channel, read, note=None):
    info = {}
    if note:
        info = dict(
            note_id=note,
            recording_id=str(uuid4()),
            append_to_article=True,
            timezone="Asia/Shanghai",
        )
    with wire(site, client, channel, **info) as ws:
        line = read(ws, "ready")
        rate = 16000 if channel == "qwen" else 24000
        assert line["sample_rate"] == rate
        ws.send(pcm(rate))
        ws.send('{"action":"stop"}')
        delta = read(ws, "partial" if note else "transcript")
        assert delta["text"] == "星图" and not delta.get("final")
        final = read(ws, "segment" if note else "transcript")
        assert final["id"] == delta["id"]
        if note:
            assert final["segment"]["text"] == TEXT
        else:
            assert final["text"] == TEXT and final["final"]
        read(ws, "done")


def commands(site, client, read):
    with wire(site, client, "speech", action="commands", navigation=True) as ws:
        assert read(ws, "ready")["sample_rate"] == 24000
        received = set()
        for _ in range(3):
            ws.send(pcm(24000))
            ws.send('{"action":"commit"}')
            partial = read(ws, "transcript")
            final = read(ws, "transcript")
            assert not partial["final"] and final["final"] and final["text"] == TEXT
            assert partial["id"] == final["id"] and final["id"] not in received
            received.add(final["id"])
        ws.send('{"action":"stop"}')
        read(ws, "done")


def exercise(db, root, address, token, events, mode, browser=None):
    files = root / "files"
    files.mkdir()
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    reader = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
    assert owner > 0 and reader > 0 and owner != reader
    connections = [
        dict(
            id=name,
            name=name,
            kind="transcription",
            protocol=protocol,
            model=model,
            base_url=BASE,
            api_key=token,
        )
        for name, protocol, model in [
            ("speech", "openai-realtime", "gpt-live-transcribe"),
            ("whisper", "openai-realtime", "gpt-realtime-whisper"),
            ("qwen", "qwen-asr-realtime", "qwen3-asr-flash-realtime"),
            ("dash", "dashscope-asr", "paraformer-realtime-v2"),
        ]
    ]
    ca = (root / "ca.crt").read_text()
    rules = [
        dict(
            user_id=owner,
            connection_id=c["id"],
            base_url=BASE,
            protocol=c["protocol"],
            address=address,
            ca_pem=ca,
            allow_shared=c["id"] == "speech",
        )
        for c in connections
    ]
    cfg = dict(connections=connections, transcription="speech")
    upload = dict(sample(24000), connection_id="speech", cleanup=False)
    untrusted = [dict(r, ca_pem=(root / "untrusted.crt").read_text()) for r in rules]
    with candidate(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps(untrusted)) as base:
        request, _ = clients(base + "/api", ("mapper",))
        request(SETTINGS, cfg)
        request("/ai/transcribe", upload, status=400)
        assert events() == ["ready"]
    print("PASS wrong root rejected before the WebSocket Upgrade request")

    other_host = BASE.replace(DOMAIN, "other.example.invalid")
    other = [dict(r, base_url=other_host) for r in rules]
    with candidate(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps(other)) as base:
        request, _ = clients(base + "/api", ("mapper",))
        request(
            SETTINGS, dict(cfg, connections=[dict(c, base_url=other_host) for c in connections])
        )
        request("/ai/transcribe", upload, status=400)
        assert events() == ["ready"]
        request(SETTINGS, cfg)
    print("PASS trusted root with a different certificate name rejected before Upgrade")

    with candidate(
        db,
        files,
        MODEL_PRIVATE_UPSTREAMS=json.dumps(rules),
        SUPERADMIN_IDS=str(owner),
        **({"WEB_ROOT": str(browser.web)} if browser else {}),
        **same_origin(),
    ) as site:
        _, actor, guest = clients(site + "/api", ("mapper", "reader"))

        def call(path, body=None, code=200, who=actor, method=None):
            response = who.request(
                method or ("GET" if body is None else "POST"),
                site + "/api/v2" + path,
                json=body,
                timeout=16,
                allow_redirects=False,
            )
            assert response.status_code == code, (path, code, response.status_code, events()[-4:])
            forbid = (token, address, "private fixture text", upload["audio"])
            assert not any(value in response.text for value in forbid)
            if who is guest:
                assert DOMAIN not in response.text and BASE not in response.text
            return response.json() if response.content else None

        def read(ws, kind):
            raw = ws.recv(timeout=8)
            assert not any(
                value in raw for value in (token, address, "private fixture text", upload["audio"])
            )
            frame = json.loads(raw)
            assert frame["type"] == kind, (kind, frame["type"], frame.get("code"), events()[-3:])
            return frame

        current = call(SETTINGS)
        assert all(c.get("has_key") for c in current["connections"])
        assert {item["id"] for item in call("/notes/live-connections")} == {
            c["id"] for c in connections
        }
        call("/ai/transcribe", upload, 400, guest)
        assert events() == ["ready"]
        for connection in connections:
            cid = connection["id"]
            body = dict(sample(16000 if cid in ("qwen", "dash") else 24000), connection_id=cid)
            result = call("/ai/test", body)
            assert result["text"] == TEXT and "first_text_ms" in result
            print("PASS stored", cid, "uses authenticated WSS and recognizes the test file")
        assert call("/ai/transcribe", upload)["text"] == TEXT

        for failure in ("redirect", "refused", "disconnect", "error"):
            mode.write_text(failure)
            before = len(events())
            call("/ai/transcribe", upload, 400)
            assert events()[before:].count("handshake openai") == 1
        mode.write_text("normal")
        assert not any(line.startswith("unexpected") for line in events())
        print(
            "PASS failed upgrades, cut stream and provider error have no retry, fallback or raw error text"
        )

        check_stream(site, actor, "speech", read)
        check_stream(site, actor, "whisper", read)
        check_stream(site, actor, "qwen", read)
        count = events().count("handshake openai")
        commands(site, actor, read)
        assert events().count("handshake openai") == count + 1
        print("PASS three commands use one WSS connection and three distinct caption IDs")
        note = call("/notes", dict(title="Recording test", content="Before"), 201)["id"]
        check_stream(site, actor, "speech", read, note)
        saved = call(f"/notes/{note}")
        assert saved["content"].count(TEXT) == 1
        assert (
            int(sql(db, f"SELECT count(*) FROM aster_note_segments WHERE note_id={int(note)}")) == 1
        )
        print(
            "PASS assistant partial and final plus a note segment written once to the owner's article"
        )

        control = next(c for c in current["share_controls"] if c["connection_id"] == "speech")
        grant = dict(
            connection_id="speech",
            version=control["version"],
            recipients=[dict(id=reader, username="reader")],
            days=1,
            allow_automations=False,
        )
        assert call(SHARES, grant, 201)["added"] == 1

        def offered():
            choices = call("/notes/live-connections", who=guest)
            assert len(choices) == 1 and choices[0]["id"].startswith("shared-")
            return choices[0]["id"]

        original = offered()
        mode.write_text("hold")
        try:
            with wire(site, guest, original) as ws:
                data = read(ws, "ready")
                assert DOMAIN not in str(data) and data["endpoint"].startswith("shared:")
                ws.send(pcm(24000))
                ws.send('{"action":"stop"}')
                partial = read(ws, "transcript")
                assert not partial["final"]
                call(SHARES + "/" + original.removeprefix("shared-"), code=204, method="DELETE")
                error = read(ws, "error")
                assert error["code"] == "authentication" and TEXT not in str(error), error["code"]
        finally:
            mode.write_text("normal")
        assert not call("/notes/live-connections", who=guest)
        assert call(SHARES, grant, 201)["added"] == 1
        new = offered()
        assert new != original
        count = events().count("handshake openai")
        with wire(site, guest, original) as ws:
            read(ws, "error")
        assert events().count("handshake openai") == count
        check_stream(site, guest, new, read)
        assert not any(line.startswith("unexpected") for line in events())
        print(
            "PASS in-flight revoke stops final text, obsolete grant cannot open a socket, new grant works"
        )
        # Return the provider's final event immediately after revocation,
        # before the periodic access check would normally have fired.
        note = call("/notes", dict(title="Revoke", content="Keep"), 201, guest)["id"]
        mode.write_text("hold")
        try:
            with wire(
                site,
                guest,
                new,
                note_id=note,
                recording_id=str(uuid4()),
                append_to_article=True,
                timezone="Asia/Shanghai",
            ) as ws:
                assert read(ws, "ready")["sample_rate"] == 24000
                ws.send(pcm(24000))
                ws.send('{"action":"stop"}')
                assert read(ws, "partial")["text"] == "星图"
                call(SHARES + "/" + new.removeprefix("shared-"), code=204, method="DELETE")
                mode.write_text("normal")
                error = read(ws, "error")
                assert error["code"] == "authentication" and TEXT not in str(error), error["code"]
        finally:
            mode.write_text("normal")
        assert call(f"/notes/{note}", who=guest)["content"] == "Keep"
        assert sql(db, f"SELECT count(*) FROM aster_note_segments WHERE note_id={int(note)}") == "0"
        print(
            "PASS no segment or article change from a caption arriving just after its grant was revoked"
        )
        if browser:
            from private_realtime_ui import journey, prepare

            prepare(guest, call, browser.zh)

            def choices():
                options = call("/notes/live-connections", who=guest)
                assert sum(r["id"] == "personal" for r in options) == 1
                return [r["id"] for r in options if r["id"].startswith("shared-")]

            flows = ["note", "chat"]
            if browser.control:
                flows = ["control"]
            if browser.note_stop:
                flows = ["note-stop"]
            for flow in flows:
                assert call(SHARES, grant, 201)["added"] == 1
                (shared,) = choices()
                before = events().count("handshake openai")
                mode.write_text({"control": "control", "note-stop": "normal"}.get(flow, "hold"))
                try:
                    journey(browser, site, note, flow, shared, guest, call)
                finally:
                    mode.write_text("normal")
                assert not choices()
                expected = 3 if flow == "control" else 1
                assert events().count("handshake openai") == before + expected
                original = call(f"/notes/{note}", who=guest)["content"]
                rows = sql(db, f"SELECT count(*) FROM aster_note_segments WHERE note_id={int(note)}")
                assert not any(line.startswith("unexpected") for line in events())
                if flow == "note-stop":
                    assert original.startswith("Keep") and original.count(TEXT) == 1
                    assert rows == "1"
                    print("PASS note stream interrupted, previous text kept and one segment saved")
                    continue
                assert original == "Keep" and rows == "0"
                print("PASS", flow, "revoked, unchanged note and no extra model connection")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    options = None
    if len(sys.argv) > 1:
        from private_realtime_ui import arguments

        options = arguments()
    lib = Path(os.environ["ASTERING_LAB_DIR"]) / PACKAGE
    wheel = lib.read_bytes()
    if sha256(wheel).hexdigest() != CHECKSUM:
        raise RuntimeError("Unexpected test dependency")
    sys.path.insert(0, str(lib))
    key = secrets.token_hex(32)
    with TemporaryDirectory() as work, database("b") as db:
        root = Path(work)
        pg = root / "archive"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        with private_peer(
            root, DOMAIN, PEER.read_text(), {"token": key.encode(), "library": wheel}
        ) as (address, events, mode):
            exercise(db, root, address, key, events, mode, options)
