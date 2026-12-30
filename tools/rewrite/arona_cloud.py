"""Run the two-device Arona journey on a fresh isolated database and a pinned TLS peer.

Use arona_live.py's lab environment, A3_WEB and a fresh ARONA_EVIDENCE directory.
Pass --binary to exercise a packaged server for both migrations and HTTP.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
from tempfile import TemporaryDirectory

from browser_env import browser_env
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
import traffic_http


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    evidence = Path(os.environ["ARONA_EVIDENCE"]).resolve()
    engine = os.environ.get("ENGINE", "chromium")
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab) and not evidence.is_relative_to(web)
    evidence.mkdir(parents=True, mode=0o700, exist_ok=True)
    assert not any(evidence.iterdir())
    binary = (args.binary or candidate_binary()).resolve(strict=True)
    assert binary.is_file() and os.access(binary, os.X_OK)
    traffic_http.BIN = binary
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="arona-cloud-") as tmp, database("c") as db:
        work = Path(tmp)
        files = work / "files"
        files.mkdir()
        for action in ("init", "up"):
            subprocess.run([binary, "migrate", action], env=traffic_http.config(db, files),
                           check=True, capture_output=True, timeout=140)
        users = [dict(signup(), language="en") for _ in range(2)]
        with traffic_http.candidate(db, files, **settings) as base:
            for user in users:
                user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
        owner = users[0]
        secret = secrets.token_hex(32)
        peer = Path(__file__).with_name("arona_shared_chat_peer.py").read_text()
        common = Path(__file__).with_name("providers") / "arona_peer.py"
        with private_peer(work, DOMAIN, peer, dict(token=secret.encode(), common=common.read_bytes())) as fixture:
            host, events, _ = fixture
            connection = dict(id="arona-fixture", name="Isolated model", kind="chat", model="arona-lab",
                              protocol="openai-chat", base_url=BASE, api_key=secret)
            rule = dict(user_id=owner["uid"], connection_id=connection["id"], protocol=connection["protocol"],
                        base_url=BASE, address=host, allow_shared=True, ca_pem=(work / "ca.crt").read_text())
            settings.update(same_origin(), SUPERADMIN_IDS=str(owner["uid"]), MODEL_PRIVATE_UPSTREAMS=json.dumps([rule]))
            with traffic_http.candidate(db, files, **settings) as base:
                token = call(base + "/api", "/login", data={k: owner[k] for k in ("username", "password")})["token"]
                call(base + "/api", "/ai/settings", token=token,
                     data=dict(connections=[connection], assistant=connection["id"]))
                payload = dict(base=base, users=users, evidence=str(evidence), engine=engine)
                subprocess.run(["node", "tests/arona_cloud.mjs"], cwd=ROOT / "web",
                               env=browser_env(lab, engine), timeout=180, check=True, text=True,
                               input=json.dumps(payload))
                assert events() == ["ready"] + ["initial shared reply", "newly granted reply"] * 2
                print("PASS isolated model received exactly four intended turns across built-in and custom defaults", flush=True)


if __name__ == "__main__":
    main()
