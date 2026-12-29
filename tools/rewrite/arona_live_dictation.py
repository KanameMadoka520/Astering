"""Pinned speech wire fixtures for isolating the lifetime of an Arona recording."""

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


def configure_live_dictation(peers, lab, work, env, users, connections, rules, *, provider, overlap=False):
    library = (lab / SPEECH_PACKAGE).read_bytes()
    assert sha256(library).hexdigest() == SPEECH_CHECKSUM
    speech_root = work / "speech"
    speech_root.mkdir()
    key = secrets.token_hex(32)
    documents = dict(token=key.encode(), library=library)
    if provider != "qwen":
        documents["verifyonset"] = b""
        if overlap or env.get("ARONA_VOICE_PREVIEW") == "1":
            phrase = "打开日历，不对，打开网盘。" if overlap else "Where did I put that thing?"
            documents["intentphrase"] = phrase.encode()
            env["ARONA_VOICE_PREVIEW_PHRASE"] = phrase
    address, events, channel = peers.enter_context(private_peer(
        speech_root, DOMAIN, SPEECH_PEER.read_text(), documents,
    ))
    env["ARONA_SPEECH_MODE"] = str(channel)
    if provider == "qwen":
        stop = Event()
        observer = Thread(target=observe_dictation_closes, args=(events, channel, stop))
        observer.start()

        def end_observation():
            stop.set()
            observer.join()

        peers.callback(end_observation)
    protocol, model = {
        "qwen": ("qwen-asr-realtime", "qwen3-asr-flash-realtime"),
        "openai": ("openai-realtime", "gpt-live-transcribe"),
        "dash": ("dashscope-asr", "fun-asr-realtime"),
    }[provider]
    env["ARONA_SPEECH_PROVIDER"] = provider
    owner = dict(id="arona-live-primary", name="Isolated live recognizer", kind="transcription",
                 protocol=protocol, model=model, base_url=BASE, api_key=key)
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


def check_continuous_dictation(events, provider):
    trace = events()
    segment = f"{'commit' if provider == 'openai' else 'segment'} {provider}"
    opening = [f"handshake {provider}", f"configured {provider}"]
    caption = f"caption {provider}"
    closing = ["finished dash", "closed"] if provider == "dash" else ["closed"]
    assert [row.rsplit(" ", 1)[0] if row.rsplit(" ", 1)[-1].isdigit() else row for row in trace] == [
        "ready", *opening, segment, caption, segment, caption, *closing,
        *opening, segment, f"verified onset {provider}", caption, *closing,
    ], trace
    assert all(int(row.split()[2]) >= 8000 for row in trace if row.startswith(segment + " ")), trace
    print(f"PASS isolated {provider} WSS: two finals before idle release, one after reconnect, onset verified", flush=True)


def check_overlap(events):
    trace = events()
    stages = [row.rsplit(" ", 1)[0] if row.rsplit(" ", 1)[-1].isdigit() else row for row in trace]
    assert stages == [
        "ready", "handshake openai", "configured openai", "commit openai", "caption openai",
        "commit openai", "verified onset openai", "caption openai", "closed",
    ], trace
    assert all(int(row.split()[2]) >= 8000 for row in trace if row.startswith("commit openai ")), trace
    print("PASS isolated OpenAI WSS: one connection and two ordered finals with the queued second onset intact",
          flush=True)
