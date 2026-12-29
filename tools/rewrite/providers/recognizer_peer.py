"""One TLS recognizer in an internal, read-only, disposable test container."""

from array import array
import base64
from http import HTTPStatus
import json
import logging
from pathlib import Path
import ssl
import sys
import time

# The runner supplies a hash-checked pure Python wheel. No installers or
# network downloads run in either application or in this peer.
sys.path.insert(0, "/test/library")
from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

logging.disable(logging.CRITICAL)
TOKEN = Path("token").read_text()
MODE = Path("mode")
VERIFY_ONSET = Path("verifyonset").is_file()
# Only used by the isolated voice-control browser journey. The interim
# transcript intentionally names a different page from each confirmed turn.
CONTROL = iter((
    "Open notes", "Open drive", "Open notes", "Open voice control settings", "Open calendar",
))
PATHS = {
    "/v1/realtime?intent=transcription": "openai",
    "/v1/api-ws/v1/realtime?model=qwen3-asr-flash-realtime": "qwen",
    "/v1/api-ws/v1/inference": "dash",
}
HOST = "models.example.invalid:8443"
TEXT = "星图 meeting"
INTENT_PHRASE = Path("intentphrase").read_text() if Path("intentphrase").is_file() else None


def samples(pcm):
    result = array("h")
    result.frombytes(pcm)
    if sys.byteorder != "little":
        result.byteswap()
    return result


def check_onset(pcm, rate=24000):
    decoded = samples(pcm)
    # The isolated waveform begins with a 240 ms low tone before a higher
    # tone. Ignore the pre-roll silence, then verify both frequency bands.
    start = next(index for index, value in enumerate(decoded) if abs(value) > 400)
    bands = []
    window = rate // 50
    for offset in range(start, min(start + rate, len(decoded)), window):
        frame = decoded[offset : offset + window]
        bands.append(sum((a < 0) != (b < 0) for a, b in zip(frame, frame[1:])))
    # Allow a boundary window affected by resampling or a fade, while
    # requiring most of the opening tone to arrive before the first high band.
    opening = next((index for index, value in enumerate(bands) if value >= 21), len(bands))
    assert sum(5 <= crossings <= 13 for crossings in bands[:opening]) >= 8 and 8 <= opening <= 13
    assert sum(crossings >= 21 for crossings in bands[8:]) >= 12


def await_release():
    until = time.monotonic() + 12
    while MODE.read_text() in ("hold", "hold-onset") and time.monotonic() < until:
        time.sleep(0.02)


def continuous_dash(conn, task, send):
    def caption(index, text, final):
        sentence = {"sentence_id": index, "text": text, "sentence_end": final}
        send({"header": {"event": "result-generated", "task_id": task},
              "payload": {"output": {"sentence": sentence}}})

    index = quiet = total = 0
    phrase = bytearray()
    onset = False
    while True:
        packet = conn.recv(timeout=15)
        if not isinstance(packet, bytes):
            header = json.loads(packet)["header"]
            assert header["action"] == "finish-task" and header["task_id"] == task
            assert not phrase
            send({"header": {"event": "task-finished", "task_id": task}})
            print("finished dash", total)
            return
        total += len(packet)
        audible = any(abs(value) > 400 for value in samples(packet))
        if audible:
            quiet = 0
            if not phrase:
                index += 1
                onset = MODE.read_text() == "hold-onset"
                caption(index, INTENT_PHRASE if onset and INTENT_PHRASE else "星图", False)
        if not phrase and not audible:
            continue
        phrase.extend(packet)
        assert len(phrase) < 320000
        if audible:
            continue
        quiet += len(packet)
        if quiet < 16000:
            continue
        print("segment dash", len(phrase))
        if onset:
            check_onset(phrase, 16000)
            print("verified onset dash")
        await_release()
        final = INTENT_PHRASE if onset and INTENT_PHRASE else TEXT
        caption(index, final, True)
        caption(index, final, True)
        caption(index, "stale synthetic caption", False)
        print("caption dash")
        phrase.clear()


def check(connection, request):
    kind = PATHS.get(request.path)
    if (
        not kind
        or request.headers.get("Host") != HOST
        or request.headers.get("Authorization") != "Bearer " + TOKEN
    ):
        print("unexpected request")
        return connection.respond(HTTPStatus.FORBIDDEN, "refused")
    print("handshake", kind)
    if MODE.read_text() == "redirect":
        response = connection.respond(HTTPStatus.TEMPORARY_REDIRECT, "redirect")
        response.headers["Location"] = "wss://" + HOST + "/v1/other"
        return response
    if MODE.read_text() == "refused":
        return connection.respond(HTTPStatus.UNAUTHORIZED, "private fixture text")


def recognize(conn):
    kind = PATHS[conn.request.path]

    def send(message):
        conn.send(json.dumps(message))

    first = json.loads(conn.recv(timeout=5))
    server_vad = False
    if kind == "dash":
        header = first["header"]
        assert header["action"] == "run-task"
        params = first["payload"]["parameters"]
        assert params["sample_rate"] == 16000
        assert first["payload"]["model"] == ("fun-asr-realtime" if VERIFY_ONSET else "paraformer-realtime-v2")
        task = header["task_id"]
        send({"header": {"event": "task-started", "task_id": task}})
    else:
        assert first["type"] == "session.update"
        session = first["session"]
        if kind == "openai":
            audio = session["audio"]["input"]
            assert session["type"] == "transcription"
            assert audio["format"] == {"type": "audio/pcm", "rate": 24000}
            assert audio["turn_detection"] is None
            assert audio["transcription"]["model"] in (
                "gpt-live-transcribe",
                "gpt-realtime-whisper",
            )
        else:
            assert session["sample_rate"] == 16000 and session["input_audio_format"] == "pcm"
            server_vad = bool(session["turn_detection"])
            if server_vad:
                assert session["turn_detection"]["type"] == "server_vad"
        send({"type": "session.created"})
        send({"type": "session.updated"})
    print("configured", kind)
    if kind == "dash" and VERIFY_ONSET:
        assert params["heartbeat"] is True and params["multi_threshold_mode_enabled"] is True
        return continuous_dash(conn, task, send)

    size = index = 0
    pcm = bytearray() if VERIFY_ONSET and kind == "openai" else None
    while True:
        packet = conn.recv(timeout=15)
        if isinstance(packet, bytes):
            assert kind == "dash"
            size += len(packet)
            continue
        data = json.loads(packet)
        if kind == "dash":
            assert data["header"]["action"] == "finish-task" and data["header"]["task_id"] == task
            if size:
                sentence = {
                    "sentence_id": 1,
                    "text": TEXT,
                    "sentence_end": True,
                    "begin_time": 0,
                    "end_time": 100,
                }
                send(
                    {
                        "header": {"event": "result-generated", "task_id": task},
                        "payload": {"output": {"sentence": sentence}},
                    }
                )
            send({"header": {"event": "task-finished", "task_id": task}})
            print("finished", kind, size)
            return
        action = data["type"]
        if action == "session.finish":
            assert kind == "qwen"
            send({"type": "session.finished"})
            print("finished", kind, size)
            return
        if action == "input_audio_buffer.append":
            raw = base64.b64decode(data["audio"], validate=True)
            assert len(raw) and len(raw) % 2 == 0
            size += len(raw)
            if pcm is not None:
                assert size <= 1000000
                pcm.extend(raw)
            # Realtime Qwen uses provider turn detection. File uploads
            # instead send an explicit commit after the last sample.
            if not server_vad or size < 9600:
                continue
        else:
            assert action == "input_audio_buffer.commit" and not server_vad
        assert 0 < size <= 1000000
        index += 1
        uid = "turn-" + str(index)
        print("commit", kind, size)
        mode = MODE.read_text()
        onset = pcm is not None and mode == "hold-onset"
        if onset:
            check_onset(pcm)
            print("verified onset", kind)
        if pcm is not None:
            pcm.clear()
        control = mode == "control"
        if control:
            assert kind == "openai"
            answer = next(CONTROL)
            preview = "Open drive" if answer == "Open calendar" else "Open calendar"
        elif onset and INTENT_PHRASE:
            answer = preview = INTENT_PHRASE
        else:
            answer, preview = TEXT, "星图"
        prefix = "conversation.item.input_audio_transcription."
        if kind == "openai":
            send({"type": "input_audio_buffer.committed", "item_id": uid})
            send({"type": prefix + "delta", "item_id": uid, "delta": preview})
        else:
            send({"type": prefix + "text", "item_id": uid, "text": "星", "stash": "图"})
        if MODE.read_text() == "disconnect":
            conn.close(1011)
            return
        if MODE.read_text() == "error":
            send({"type": "error", "error": {"message": "private fixture text"}})
            return
        await_release()
        if control:
            time.sleep(0.65)
        send({"type": prefix + "completed", "item_id": uid, "transcript": answer})
        print("caption", kind)
        size = 0


def record(connection):
    try:
        recognize(connection)
    except ConnectionClosed:
        pass
    except Exception as exc:
        print("unexpected", type(exc).__name__)
    finally:
        print("closed")


context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain("server.crt", "server.key")
with serve(
    record,
    "0.0.0.0",
    8443,
    ssl=context,
    process_request=check,
    compression=None,
    max_size=1048576,
    close_timeout=1,
    open_timeout=5,
) as server:
    print("ready")
    server.serve_forever()
