"""Ordinary Rust CLI + Svelte, restricted TLS model routing and grant lifecycle."""

import argparse
from contextlib import nullcontext
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess as sp
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from private_fixture import private_peer
from private_models import BASE, DOMAIN, MOCK, SETTINGS, silence
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


def run(web, out, engine, width, live_grant=False):
    assert width in (320, 390, 1366)
    assert web.is_dir() and (web / "index.html").is_file()
    assert not any(entry.is_symlink() for entry in web.rglob("*"))
    allowed = (
        "PATH",
        "HOME",
        "LANG",
        "PLAYWRIGHT_BROWSERS_PATH",
        "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS",
        "GIO_EXTRA_MODULES",
        "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS",
        "LIBGL_DRIVERS_PATH",
        "LIBGL_ALWAYS_SOFTWARE",
        "EGL_PLATFORM",
    )
    env = {name: os.environ[name] for name in allowed if name in os.environ}
    wrapper = Path(os.environ["ASTERING_LAB_DIR"]) / "wk-browser"
    if engine == "webkit" and wrapper.is_file():
        env["BROWSER_PATH"] = str(wrapper)
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "seed", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        if live_grant:
            cli(db, files, "migrate", "up")
            assert sql(db, "SELECT to_regprocedure('astering_realtime_signal()') IS NOT NULL") == "t"
        if width == 1366 or engine == "firefox" or live_grant:
            sql(db, "UPDATE users SET language='en' WHERE username IN ('reader','mapper')")
        owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        assert owner > 0
        key = secrets.token_hex(32)
        with private_peer(root, DOMAIN, MOCK.read_text(), {"token": key.encode()}) as (
            addr,
            events,
            _,
        ):
            text = dict(
                id="text",
                name="Spectrum",
                model="lab-text",
                kind="chat",
                protocol="openai-chat",
                base_url=BASE,
                api_key=key,
            )
            audio = dict(
                id="file",
                name="Ridge · Voice",
                model="lab-file",
                kind="transcription",
                protocol="openai-transcription",
                base_url=BASE,
                api_key=key,
            )
            realtime = dict(
                id="live",
                name="Field mic",
                kind="transcription",
                model="gpt-live-transcribe",
                protocol="openai-realtime",
                base_url="wss://127.0.0.1:1/v1",
                api_key=secrets.token_hex(32),
            )
            bindings = [
                dict(
                    user_id=owner,
                    connection_id=c["id"],
                    protocol=c["protocol"],
                    base_url=BASE,
                    address=addr,
                    ca_pem=(root / "ca.crt").read_text(),
                )
                for c in (text, audio)
            ]
            payload = None
            for restricted in ((False,) if live_grant else (False, True)):
                rules = [
                    dict(row, allow_shared=not restricted and row["connection_id"] == "file")
                    for row in bindings
                ]
                with candidate(
                    db,
                    files,
                    WEB_ROOT=str(web),
                    SUPERADMIN_IDS=str(owner),
                    MODEL_PRIVATE_UPSTREAMS=json.dumps(rules),
                    **(same_origin() if live_grant else {}),
                ) as base:
                    call, person, recipient = clients(base + "/api", ("mapper", "reader"))
                    if not restricted:
                        call(
                            SETTINGS,
                            dict(
                                connections=[text, audio, realtime],
                                assistant="text",
                                transcription="file",
                                cleanup="text",
                            ),
                        )
                        if live_grant:
                            call(SETTINGS, {"connections": [dict(
                                id="reader-voice", name="Reader voice", model="personal-file", kind="transcription",
                                protocol="openai-transcription", base_url="https://personal.example.invalid/v1",
                            )]}, who=recipient)
                    else:
                        assert not call(SETTINGS, who=recipient).get("shared_connections")
                        assert events() == ["ready", "speech"]
                    control = next(
                        c for c in call(SETTINGS)["share_controls"] if c["connection_id"] == "file"
                    )
                    assert bool(control.get("revoke_only")) == restricted
                    assert control["count"] == int(restricted)
                    params = dict(
                        base=base,
                        password=os.environ["LAB_LOGIN"],
                        output=str(out),
                        width=width,
                        engine=engine,
                        restricted=restricted,
                    )
                    if live_grant:
                        params["sample"] = silence()
                    sp.run(
                        ["node", "tests/private-models-grant-live.mjs" if live_grant else "tests/private-models.mjs"],
                        cwd=ROOT / "web",
                        env=env,
                        input=json.dumps(params),
                        text=True,
                        check=True,
                        timeout=140,
                    )
                    shared = call(SETTINGS, who=recipient)
                    assert key not in str(shared) and DOMAIN not in str(shared)
                    if live_grant:
                        assert not shared.get("shared_connections") and shared.get("transcription") == "reader-voice"
                        (personal,) = shared["connections"]
                        assert personal["name"] == "Unfinished personal speech"
                        assert not call(SETTINGS).get("transcription")
                        assert events() == ["ready", "speech", "speech"]
                    elif restricted:
                        assert not shared.get("shared_connections")
                        assert (
                            next(
                                c
                                for c in call(SETTINGS)["share_controls"]
                                if c["connection_id"] == "file"
                            )["count"]
                            == 0
                        )
                        assert payload
                        call("/ai/transcribe", payload, status=400, who=recipient)
                        assert events() == ["ready", "speech"]
                    else:
                        (one,) = shared["shared_connections"]
                        assert (
                            one["id"].startswith("shared-") and one["id"] == shared["transcription"]
                        )
                        assert not one.get("expires_at") and not one.get("allow_automations")
                        payload = dict(silence(), connection_id=one["id"], cleanup=False)
                        result = call("/ai/transcribe", payload, who=recipient)
                        assert result["text"] == "test input" and result["endpoint"].startswith(
                            "shared:"
                        )
                    person.close()
                    recipient.close()
    if not live_grant:
        print("PASS one grant, one synthetic speech request, server policy change, no further delivery",
              engine, width, flush=True)


def same_origin():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = f"127.0.0.1:{sock.getsockname()[1]}"
    return dict(SERVICE_INTERFACE=address, SERVICE_PUBLICURL=f"http://{address}/")


def outgoing_shares(web, out, engine, width, language, with_site_source, check_voice_capture):
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "seed", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        cli(db, files, "migrate", "up")
        sql(db, f"UPDATE users SET language='{language}' WHERE username IN ('reader','editor','mapper')")
        sql(db, "UPDATE users SET name='Fixture colleague' WHERE username IN ('reader','editor')")
        owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        key = secrets.token_hex(32)
        records = [
            dict(id="text", name="Spectrum", model="lab-text", kind="chat", protocol="openai-chat",
                 base_url=BASE, api_key=key),
            dict(id="file", name="Ridge Voice", model="lab-file", kind="transcription",
                 protocol="openai-transcription", base_url=BASE, api_key=key),
        ]
        recognizer = nullcontext()
        voice_clip = None
        if with_site_source:
            from voice_corpus import corpus, worker
            recognizer = worker(root / "site")
            if check_voice_capture:
                from base64 import b64encode
                phrase, wav = corpus()[0][25]
                voice_clip = {"phrase": phrase, "wav": b64encode(wav).decode("ascii")}
        with private_peer(root, DOMAIN, MOCK.read_text(), {"token": key.encode()}) as (addr, events, _), recognizer as site:
            rules = [
                dict(user_id=owner, connection_id=c["id"], protocol=c["protocol"], base_url=BASE,
                     address=addr, ca_pem=(root / "ca.crt").read_text(), allow_shared=True)
                for c in records
            ]
            speech = {"NAVIGATION_SOCKET": str(site)} if site else {}
            with candidate(db, files, WEB_ROOT=str(web), SUPERADMIN_IDS=str(owner),
                           MODEL_PRIVATE_UPSTREAMS=json.dumps(rules), **same_origin(), **speech) as base:
                call, person = clients(base + "/api", ("mapper",))
                try:
                    call(SETTINGS, {"connections": records, "assistant": "text", "transcription": "file"})
                    sp.run(
                        ["node", "tests/private-models-outgoing.mjs"], cwd=ROOT / "web",
                        env=browser_env(Path(os.environ["ASTERING_LAB_DIR"]), engine),
                        input=json.dumps(dict(base=base, password=os.environ["LAB_LOGIN"], output=str(out),
                                              width=width, engine=engine, language=language,
                                              withSiteSource=with_site_source, voiceClip=voice_clip)),
                        text=True, check=True, timeout=120,
                    )
                    assert events() == ["ready"], "Settings unexpectedly contacted the provider"
                    assert key not in str(call(SETTINGS)), "Settings revealed the provider credential"
                finally:
                    person.close()


def legacy_outgoing(out, engine, width):
    from urllib.parse import urlsplit

    from arona_legacy import assert_private_containers
    from compass_flow import loopback
    from restore import old

    language = "zh-CN" if width == 320 else "en"
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "seed", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        sql(db, f"UPDATE users SET language='{language}' WHERE username IN ('reader','mapper')")
        owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        password = os.environ["LAB_LOGIN"]
        users = [dict(username=username, password=password) for username in ("mapper", "reader")]
        with old(db, files, operator=owner) as service:
            assert_private_containers(files)
            with loopback(urlsplit(service.removesuffix("/api"))) as base:
                call, person = clients(base + "/api", ("mapper",))
                try:
                    connection = dict(id="text", name="Spectrum", model="lab-text", kind="chat",
                                      protocol="openai-chat", base_url=BASE, api_key=secrets.token_hex(32))
                    call(SETTINGS, {"connections": [connection], "assistant": "text"})
                    env = browser_env(Path(os.environ["ASTERING_LAB_DIR"]), engine)
                    env["ARONA_LEGACY_SHARE_WIDTH"] = str(width)
                    sp.run(
                        ["node", "tests/private-models-outgoing-legacy.mjs"], cwd=ROOT / "web",
                        env=env, input=json.dumps(dict(base=base, users=users, evidence=str(out), engine=engine)),
                        text=True, check=True, timeout=100,
                    )
                finally:
                    person.close()


def model_editing(web, out, engine, width, suite):
    # Reuse the restricted provider transport and extend just the catalog shape.
    program = MOCK.read_text()
    simple = 'self.respond({"data": [{"id": "small"}, {"id": "large"}, {"id": "large"}]})'
    assert program.count(simple) == 1
    catalog = [
        {"id": "small", "name": "Small text"},
        {
            "id": "lab-text",
            "name": "Spectrum Multimodal",
            "context_length": 1048576,
            "top_provider": {"max_completion_tokens": 32768},
            "architecture": {"input_modalities": ["image", "text", "video"]},
        },
        {"id": "small", "name": "Small text"},
    ]
    program = program.replace(simple, 'self.respond(' + repr({"data": catalog}) + ')')
    # Keep bearer values off the wire to the browser after the write. The
    # disposable provider (and only the provider) can attest which key it saw.
    check = 'assert self.headers["Authorization"] == "Bearer " + TOKEN'
    assert program.count(check) == 1
    program = program.replace(check, '''if self.headers["Authorization"] == "Bearer " + Path("rotated").read_text():
            print("rotation-observed")
        else:
            ''' + check)
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "seed", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        sql(db, "UPDATE users SET language='en' WHERE username IN ('reader','mapper')")
        owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        key = secrets.token_hex(32)
        rotation = secrets.token_hex(32)
        credentials = {"token": key.encode(), "rotated": rotation.encode()}
        with private_peer(root, DOMAIN, program, credentials) as (addr, events, _):
            rules = [
                dict(
                    user_id=owner,
                    connection_id="text",
                    protocol="openai-chat",
                    base_url=BASE,
                    address=addr,
                    ca_pem=(root / "ca.crt").read_text(),
                )
            ]
            with candidate(
                db,
                files,
                WEB_ROOT=str(web),
                MODEL_PRIVATE_UPSTREAMS=json.dumps(rules),
                **same_origin(),
            ) as base:
                call, person = clients(base + "/api", ("mapper",))
                text = dict(id="text", name="Spectrum", model="lab-text", kind="chat",
                            protocol="openai-chat", base_url=BASE, api_key=key)
                context = dict(id="retained", name="Independent", model="other-model", kind="chat",
                               protocol="openai-chat", base_url=BASE)
                call(SETTINGS, dict(connections=[text, context], assistant="text", cleanup="retained"))
                params = dict(base=base, password=os.environ["LAB_LOGIN"], output=str(out), width=width,
                              engine=engine, suite=suite, rotation=rotation)
                sp.run(
                    ["node", "tests/private-models-editing.mjs"], cwd=ROOT / "web",
                    env=browser_env(Path(os.environ["ASTERING_LAB_DIR"]), engine),
                    input=json.dumps(params), text=True, check=True, timeout=100,
                )
                verified = call(SETTINGS)
                assert key not in str(verified) and rotation not in str(verified), "private credential exposed"
                assert verified["assistant"] == "text" and verified["cleanup"] == "retained"
                saved = {c["name"]: c for c in verified["connections"]}
                assert saved["Shared copy"]["has_key"] is True
                if suite == "reproduce":
                    assert "Spectrum" in saved and "Unsaved spectrum" not in saved
                else:
                    edited = saved["Saved in second tab"]
                    assert edited["context_window"] == 1000000 and edited["max_output_tokens"] == 24576
                    assert edited["input_types"] == ["text", "image"] and edited["auto_compact_tokens"] == 24000
                    assert saved["Independent updated"]["model"] == "other-model"
                    policy = saved["Independent updated"]
                    assert policy["disable_auto_compact"] is True and not edited.get("disable_auto_compact")
                    assert (policy["auto_compact_tokens"], policy["context_window"], policy["max_output_tokens"]) == (
                        48000, 200000, 32000,
                    )
                    assert saved["Shared copy"]["model"] == "manual-model"
                expected = ["ready", "catalog", "catalog"]
                if suite != "reproduce":
                    expected += ["rotation-observed", "catalog"]
                assert events() == expected, "unexpected upstream traffic or credential"
                # The editor omits credential reuse at a different endpoint. Prove the
                # backend enforces the same rule if requested directly.
                row = dict(id="unsafe-copy", name="Wrong copy destination", model="lab-text",
                           kind="chat", protocol="openai-chat", base_url=BASE + "/another",
                           copy_key_from="text")
                result = person.post(base + "/api/v2" + SETTINGS, json={"connections": [row]}, timeout=8)
                assert result.status_code in (400, 422) and key not in result.text
                assert call(SETTINGS) == verified and events() == expected
                person.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("engine", choices=("chromium", "webkit", "firefox"))
    parser.add_argument("width", type=int, choices=(320, 390, 1366, 1440))
    parser.add_argument("--suite", choices=("grants", "live-grant", "editing", "reproduce", "outgoing", "outgoing-legacy"),
                        default="grants")
    parser.add_argument("--language", choices=("en", "zh-CN"))
    parser.add_argument("--with-site-source", action="store_true", help="compare site and shared voice in outgoing")
    parser.add_argument("--check-voice-capture", action="store_true", help="keep a synthetic phrase through the first subscription")
    args = parser.parse_args()
    if args.check_voice_capture and (not args.with_site_source or args.engine != "chromium"):
        parser.error("--check-voice-capture requires Chromium and --with-site-source")
    if args.width == 1440 and args.suite in ("grants", "live-grant"):
        parser.error("The original grant suites use 320, 390, or 1366 pixels")
    if args.with_site_source and args.suite != "outgoing":
        parser.error("--with-site-source requires --suite outgoing")
    if args.language and args.suite != "outgoing":
        parser.error("--language requires --suite outgoing")
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert args.out.resolve().is_relative_to(lab) and args.web.resolve().is_relative_to(lab)
    args.out.mkdir(exist_ok=False)
    verify_lab()
    if args.suite in ("grants", "live-grant"):
        run(args.web, args.out, args.engine, args.width, live_grant=args.suite == "live-grant")
    elif args.suite == "outgoing-legacy":
        legacy_outgoing(args.out, args.engine, args.width)
    else:
        assert args.web.is_dir() and (args.web / "index.html").is_file()
        assert not any(entry.is_symlink() for entry in args.web.rglob("*"))
        if args.suite == "outgoing":
            language = args.language or ("zh-CN" if args.width == 320 else "en")
            outgoing_shares(args.web, args.out, args.engine, args.width, language, args.with_site_source,
                            args.check_voice_capture)
        else:
            model_editing(args.web, args.out, args.engine, args.width, args.suite)


if __name__ == "__main__":
    main()
