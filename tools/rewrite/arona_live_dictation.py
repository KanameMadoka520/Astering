"""Pinned Qwen wire fixture for isolating the lifetime of an Arona recording."""

from hashlib import sha256
import secrets
from threading import Event, Thread

from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_realtime import CHECKSUM as SPEECH_CHECKSUM, PACKAGE as SPEECH_PACKAGE, PEER as SPEECH_PEER


def observe_dictation_closes(events, channel, stop):
    for number in range(1, 4):
        while not stop.wait(0.15):
            if channel.read_text() == "normal" and events().count("closed") >= number:
                channel.with_name(f"closed-{number}").touch()
                break


def configure_live_dictation(peers, lab, work, env, users, connections, rules):
    library = (lab / SPEECH_PACKAGE).read_bytes()
    assert sha256(library).hexdigest() == SPEECH_CHECKSUM
    speech_root = work / "speech"
    speech_root.mkdir()
    key = secrets.token_hex(32)
    address, events, channel = peers.enter_context(private_peer(
        speech_root, DOMAIN, SPEECH_PEER.read_text(), dict(token=key.encode(), library=library),
    ))
    env["ARONA_SPEECH_MODE"] = str(channel)
    stop = Event()
    observer = Thread(target=observe_dictation_closes, args=(events, channel, stop))
    observer.start()

    def end_observation():
        stop.set()
        observer.join()

    peers.callback(end_observation)
    owner = dict(id="arona-live-primary", name="Isolated live recognizer", kind="transcription",
                 protocol="qwen-asr-realtime", model="qwen3-asr-flash-realtime", base_url=BASE, api_key=key)
    guest = dict(owner, id="arona-live-secondary", name="Independent live recognizer")
    ca = (speech_root / "ca.crt").read_text()
    for person, connection in zip(users, (owner, guest), strict=True):
        rules.append(dict(user_id=person["uid"], connection_id=connection["id"],
                          protocol=connection["protocol"], base_url=BASE, address=address, ca_pem=ca))
    connections.append(owner)
    return owner, guest, events


def check_live_dictation(events):
    trace = events()
    assert trace[0] == "ready" and all(not row.startswith("unexpected") for row in trace), trace
    for checkpoint in ("handshake qwen", "configured qwen", "closed"):
        assert trace.count(checkpoint) == 3, trace
    commits = sum(row.startswith("commit qwen ") for row in trace)
    assert commits >= 3, trace
    print(f"PASS isolated WSS: three authenticated PCM sessions closed; "
          f"{commits} provider commits and {trace.count('caption qwen')} upstream finals", flush=True)
