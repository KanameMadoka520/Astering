"""Ordinary Rust CLI + Svelte, restricted TLS model routing and grant lifecycle."""

import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess as sp
from tempfile import TemporaryDirectory

from private_fixture import private_peer
from private_models import BASE, DOMAIN, MOCK, SETTINGS, silence
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


def run(web, out, engine, width):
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
        if width == 1366 or engine == "firefox":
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
            for restricted in (False, True):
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
                    sp.run(
                        ["node", "tests/private-models.mjs"],
                        cwd=ROOT / "web",
                        env=env,
                        input=json.dumps(params),
                        text=True,
                        check=True,
                        timeout=140,
                    )
                    shared = call(SETTINGS, who=recipient)
                    assert key not in str(shared) and DOMAIN not in str(shared)
                    if restricted:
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
    print(
        "PASS one grant, one synthetic speech request, server policy change, no further delivery",
        engine,
        width,
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("engine", choices=("chromium", "webkit", "firefox"))
    parser.add_argument("width", type=int)
    args = parser.parse_args()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert args.out.resolve().is_relative_to(lab) and args.web.resolve().is_relative_to(lab)
    args.out.mkdir(exist_ok=False)
    verify_lab()
    run(args.web, args.out, args.engine, args.width)


if __name__ == "__main__":
    main()
