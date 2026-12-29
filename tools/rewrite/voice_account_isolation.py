"""Real browser account switching while speech, tools and playback are active."""

import argparse
from contextlib import ExitStack
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import secrets
import signal
from tempfile import TemporaryDirectory

from account_flow import terminate
from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from private_realtime import CHECKSUM, PACKAGE, PEER
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate

FIXTURES = Path(__file__).parent
ORIGINAL = "North archive survey"
REVISED = "North archive verification"
SPEECH_MARKERS = ("North audible passage.", "South audible passage.")


def bearer(base, person):
    return call(base + "/api", "/login", data={key: person[key] for key in ("username", "password")})["token"]


def configure_peers(stack, work, members, lab):
    """Use separate credentials, certificate roots, and listening peers for each role."""
    library = (lab / PACKAGE).read_bytes()
    assert sha256(library).hexdigest() == CHECKSUM
    recognizer = PEER.read_text()
    model = (FIXTURES / "voice_account_peer.py").read_text()
    common = (FIXTURES / "providers/arona_peer.py").read_bytes()
    traces, modes, rules, configs = [], {}, [], []
    for index, person in enumerate(members):
        role = ("first", "second")[index]
        connections = []
        for kind in ("chat", "transcription"):
            root = work / f"{role}-{kind}"
            root.mkdir()
            key = secrets.token_hex(32)
            if kind == "chat":
                # Seed the stable task target before the first real model call.
                program = model
                documents = dict(token=key.encode(), common=common)
                protocol, model_name = "openai-chat", "arona-lab"
            else:
                marker = SPEECH_MARKERS[index]
                assert recognizer.count('TEXT = "星图 meeting"') == 1
                program = recognizer.replace('TEXT = "星图 meeting"', "TEXT = " + json.dumps(marker))
                if index == 0:
                    # Count the actual delayed send attempt even if Rust has already closed the socket.
                    send = '        send({"type": prefix + "completed",'
                    assert program.count(send) == 1
                    program = program.replace(send, '        print("first recognizer final released")\n' + send)
                documents = dict(token=key.encode(), library=library)
                protocol, model_name = (("openai-realtime", "gpt-live-transcribe") if index else
                                        ("qwen-asr-realtime", "qwen3-asr-flash-realtime"))
            host, events, channel = stack.enter_context(private_peer(root, DOMAIN, program, documents))
            modes[f"{role}_{kind}"] = channel
            traces.append((role + " " + kind, events))
            name = f"{'North' if index == 0 else 'South'} {'model' if kind == 'chat' else 'recognizer'}"
            connection = dict(id=f"{role}-{kind}", name=name, model=model_name,
                              kind=kind, protocol=protocol, base_url=BASE, api_key=key)
            rules.append(dict(user_id=person["uid"], connection_id=connection["id"], protocol=protocol,
                              base_url=BASE, address=host, ca_pem=(root / "ca.crt").read_text()))
            connections.append(connection)
        configs.append(dict(connections=connections, assistant=connections[0]["id"],
                            transcription=connections[1]["id"]))
    return configs, rules, traces, modes


def verify_trace(traces):
    events = {role: log() for role, log in traces}
    assert events["first chat"] == [
        "ready", "first account reply waiting", "first account reply complete", "first account write awaiting review",
        "first account write verified before switching", "first account final released after switching",
    ]
    assert events["second chat"] == [
        "ready", "second account model saw only its own dictation and no write access",
    ]
    for role, provider in (("first", "qwen"), ("second", "openai")):
        speech = events[role + " transcription"]
        assert speech[:3] == ["ready", "handshake " + provider, "configured " + provider]
        assert speech.count("closed") == 1 and sum(row.startswith("commit " + provider + " ") for row in speech) == 1
        assert not any(row.startswith("unexpected") for row in speech)
    assert "first recognizer final released" in events["first transcription"]
    assert events["second transcription"].count("caption openai") == 1


def journey(lab, web, evidence, width):
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true",
                    MAILER_ENABLED="false", WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="a3-voice-account-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        users = [dict(signup(), language="en") for _ in range(2)]
        with candidate(db, files, **settings) as start:
            for person in users:
                person["uid"] = call(start + "/api", "/register", 201, data=person)["id"]
            original_owner = bearer(start, users[0])
            project = call(start + "/api", "/projects", 201, token=original_owner, data=dict(title="North archive"))
            task = call(start + "/api", f"/projects/{project['id']}/tasks", 201,
                        token=original_owner, data=dict(title=ORIGINAL))
        with ExitStack() as stack:
            configs, rules, traces, modes = configure_peers(stack, work, users, lab)
            for role in ("first", "second"):
                fixture = dict(role=role)
                if role == "first":
                    fixture.update(task=task["id"], project=project["id"], title=REVISED)
                (modes[role + "_chat"].parent / "fixture").write_text(json.dumps(fixture))
            with candidate(db, files, **settings, **same_origin(), MODEL_PRIVATE_UPSTREAMS=json.dumps(rules)) as base:
                conversations = []
                for index, (person, config) in enumerate(zip(users, configs, strict=True)):
                    token = bearer(base, person)
                    call(base + "/api", "/ai/settings", token=token, data=config)
                    options = dict(connection_id=config["assistant"], approval="review", search_mode="off",
                                   mode="read" if index else "write", timeout_seconds=60,
                                   max_rounds=9, max_operations=8,
                                   tool_modules=dict(project_tasks="off" if index else "write",
                                                     notes="off", compass="off"))
                    if not index:
                        options["write_project_ids"] = [project["id"]]
                    pref = "/ai/preferences"
                    revision = call(base + "/api", pref, token=token)["revision"]
                    call(base + "/api", pref, token=token, data=dict(
                        revision=revision, default_profile="custom-account-switch",
                        profiles=[dict(id="custom-account-switch", name="South chat only" if index else "North review",
                                       options=options)],
                    ))
                    chat = call(base + "/api", "/ai/conversations", 201,
                                data=dict(title="Recording notebook"), token=token)
                    conversations.append(chat["id"])

                env = browser_env(lab, "chromium")
                env.update(
                    VOICE_ACCOUNT_FIRST_CHAT=str(modes["first_chat"]),
                    VOICE_ACCOUNT_FIRST_TRANSCRIPTION=str(modes["first_transcription"]),
                    VOICE_ACCOUNT_WIDTH=str(width),
                    VOICE_ACCOUNT_TASK=str(task["id"]),
                    VOICE_ACCOUNT_CHATS=",".join(conversations),
                )
                try:
                    code = browser_test(base, "tests/voice-account-isolation.mjs", cwd=ROOT / "web",
                                        env=env, isolated=True, timeout=100, payload=json.dumps(dict(
                                            base=base, users=users, evidence=str(evidence), engine="chromium",
                                        )))
                finally:
                    for role, log in traces:
                        print(role + " isolated checkpoints:", ", ".join(log()), flush=True)
                if code:
                    raise SystemExit(code)
                verify_trace(traces)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("evidence")
    parser.add_argument("--width", type=int, choices=(390, 1366), default=1366)
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    manifest = web / ".vite/manifest.json"
    assert web != lab and web.is_relative_to(lab) and manifest.is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert re.fullmatch(r"voice-account-[a-zA-Z0-9-]+", args.evidence)
    available = int(next(line.split()[1] for line in Path("/proc/meminfo").read_text().splitlines()
                         if line.startswith("MemAvailable:")))
    assert available >= 5 * 1024 * 1024, "At least 5 GiB of available memory is required"
    binary = candidate_binary().resolve(strict=True)
    assert binary.parent.name.startswith("opt")
    evidence = lab / args.evidence
    evidence.mkdir()
    witness = dict(profile=binary.parent.name, web=web.name, width=args.width)
    for name, path in (("app_sha256", binary), ("manifest_sha256", manifest)):
        with path.open("rb") as source:
            witness[name] = file_digest(source, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(witness, indent=2) + "\n")
    status = 1
    try:
        journey(lab, web, evidence, args.width)
        status = 0
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
