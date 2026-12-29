"""Measure live browser behavior with a private model and a near-limit chat."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import secrets
import subprocess
import sys

from archive_http import cli
from conversation_scale import seed as seed_directory, turn
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from restore import ROOT, database, verify_lab
from storage_conversations import Corpus, chat
from traffic_http import candidate


def seed(files, owner):
    timestamp = datetime(2026, 12, 27, tzinfo=timezone.utc)
    records = Corpus(files, owner)
    current = chat(1)
    item = {
        "id": current, "title": "The older survey record", "created": timestamp.isoformat(),
        "updated": (timestamp + timedelta(minutes=10)).isoformat(), "read_through_reply_id": "",
        "turns": [turn(1, n, timestamp + timedelta(seconds=2 * n)) for n in range(1, 200)],
        "contexts": [[{"role": "user", "content": "Fixture survey checkpoint."},
                      {"role": "assistant", "content": "Fixture survey checked."}]] * 199,
    }
    nonce = os.urandom(12)
    sealed = records.storage.encrypt(
        nonce, json.dumps(item, ensure_ascii=False).encode(), f"conversation:{owner}:{current}".encode(),
    )
    records.path(1).write_bytes(nonce + sealed)
    return current


def main(suite="live"):
    assert suite in ("live", "directory")
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    evidence = Path(os.environ["ARONA_EVIDENCE"]).resolve()
    engine = os.environ.get("ENGINE", "chromium")
    assert engine in ("chromium", "webkit")
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir(parents=True, mode=0o700, exist_ok=True)
    allowed = (
        "PATH", "HOME", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS", "EGL_PLATFORM", "GIO_USE_PROXY_RESOLVER", "GSETTINGS_BACKEND",
        "ARONA_SCALE_EXPECT",
    )
    env = {name: os.environ[name] for name in allowed if name in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="a3-arona-scale-live-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        user = dict(signup(), language="en")
        with candidate(db, files, **settings) as base:
            user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
        if suite == "directory":
            seed_directory(files, user["uid"], include_empty=False)
            user.update(conversation=chat(6), working=chat(5))
        else:
            user["conversation"] = seed(files, user["uid"])
        token = secrets.token_hex(32)
        common = Path(__file__).with_name("providers") / "arona_peer.py"
        program = Path(__file__).with_name("arona_scale_live_peer.py").read_text()
        with private_peer(work, DOMAIN, program, dict(token=token.encode(), common=common.read_bytes())) as (host, events, mode):
            connection = dict(id="arona-fixture", name="Isolated model", model="arona-lab", kind="chat",
                              protocol="openai-chat", base_url=BASE, api_key=token,
                              context_window=250000, auto_compact_tokens=220000)
            permitted = dict(user_id=user["uid"], connection_id=connection["id"],
                             protocol=connection["protocol"], base_url=BASE, address=host,
                             ca_pem=(work / "ca.crt").read_text())
            with candidate(db, files, **settings, MODEL_PRIVATE_UPSTREAMS=json.dumps([permitted])) as base:
                auth = call(base + "/api", "/login", data={k: user[k] for k in ("username", "password")})["token"]
                call(base + "/api", "/ai/settings", token=auth,
                     data=dict(connections=[connection], assistant=connection["id"]))
                try:
                    subprocess.run(
                        ["node", f"tests/arona-scale-{suite}.mjs"], cwd=ROOT / "web", env={**env, "ARONA_PRIVATE_MODE": str(mode)},
                        input=json.dumps(dict(base=base, users=[user], evidence=str(evidence), engine=engine)),
                        text=True, timeout=160, check=True,
                    )
                finally:
                    trace = events()
                    print("Private model stages: " + ", ".join(trace), flush=True)
                expected = ["ready"]
                if suite == "live":
                    expected.append("original request failed with 503")
                assert trace == [*expected, "same request began streaming", "stream ended with the reply saved by the app"]


if __name__ == "__main__":
    main(*sys.argv[1:])
