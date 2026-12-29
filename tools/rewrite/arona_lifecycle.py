"""Gate261 browser lifecycle, with two real temporary accounts and a private model."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate

FILES = Path(__file__).parent
CONNECTION = "arona-lifecycle"


def main(args):
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(args.web).resolve(strict=True)
    evidence = lab / args.evidence
    assert evidence.name == args.evidence and args.evidence.startswith("arona-lifecycle-")
    assert web != lab and web.is_relative_to(lab) and not any(item.is_symlink() for item in web.rglob("*"))
    manifest = web / ".vite" / "manifest.json"
    assert manifest.is_file()
    browser = browser_env(lab, "chromium")
    browser.update(ARONA_LIFECYCLE_WIDTH=str(args.width), ARONA_LIFECYCLE_CYCLES=str(args.cycles),
                   ARONA_LIFECYCLE_ALLOCATIONS=str(int(args.allocations)),
                   ARONA_LIFECYCLE_SHARING_FOCUS=str(int(args.sharing_focus)))
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    evidence.mkdir(mode=0o700)
    print(f"browser evidence {evidence.name}, Rust {candidate_binary().parent.name}, "
          f"web manifest SHA256 {sha256(manifest.read_bytes()).hexdigest()}", flush=True)
    with TemporaryDirectory(prefix="a3-arona-lifecycle-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        users = [dict(signup(), language="en") for _ in range(2)]
        with candidate(db, files, **settings) as start:
            for user in users:
                user["uid"] = call(start + "/api", "/register", 201, data=user)["id"]
        if args.sharing_focus:
            settings["SUPERADMIN_IDS"] = str(users[0]["uid"])
        secret = secrets.token_hex(32)
        documents = dict(token=secret.encode(), common=(FILES / "providers" / "arona_peer.py").read_bytes())
        program = (FILES / "arona_lifecycle_peer.py").read_text()
        with private_peer(work, DOMAIN, program, documents) as (host, events, mode):
            connection = dict(id=CONNECTION, name="Lifecycle model", model="arona-lab", kind="chat",
                              protocol="openai-chat", base_url=BASE, api_key=secret)
            rules = [dict(user_id=user["uid"], connection_id=CONNECTION, protocol=connection["protocol"],
                          base_url=BASE, address=host, ca_pem=(work / "ca.crt").read_text()) for user in users]
            if args.sharing_focus:
                for rule in rules:
                    rule["allow_shared"] = True
            with candidate(db, files, **settings, **same_origin(), MODEL_PRIVATE_UPSTREAMS=json.dumps(rules)) as base:
                for index, user in enumerate(users):
                    login = {field: user[field] for field in ("username", "password")}
                    token = call(base + "/api", "/login", data=login)["token"]
                    call(base + "/api", "/ai/settings", token=token,
                         data=dict(connections=[connection], assistant=CONNECTION))
                    if args.sharing_focus and index == 0:
                        controls = call(base + "/api", "/ai/settings", token=token)["share_controls"]
                        assert any(row["connection_id"] == CONNECTION and not row.get("revoke_only")
                                   for row in controls), "Missing share control in isolated settings"
                browser["ARONA_LIFECYCLE_MODE"] = str(mode)
                try:
                    subprocess.run(
                        ["node", "tests/arona-lifecycle.mjs"], cwd=ROOT / "web",
                        input=json.dumps(dict(base=base, users=users, evidence=str(evidence), engine="chromium")),
                        env=browser, text=True, timeout=580, check=True,
                    )
                finally:
                    print("Private model checkpoints:", ", ".join(events()), flush=True)
                checkpoints = range(20, 101, 20) if args.cycles == 100 else range(1, args.cycles + 1)
                trace = events()
                assert len(trace) == 1 + 2 * len(checkpoints) and trace[0] == "ready", trace
                for index, checkpoint in enumerate(checkpoints, 1):
                    assert trace[index * 2 - 1] == f"started checkpoint {checkpoint}", trace
                    terminal = [f"sent checkpoint {checkpoint}"]
                    if index % 2 == 0:
                        terminal.append(f"closed checkpoint {checkpoint}")
                    assert trace[index * 2] in terminal, trace


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web")
    parser.add_argument("evidence")
    parser.add_argument("--width", type=int, choices=(390, 1440), default=1440)
    parser.add_argument("--cycles", type=int, choices=(2, 100), default=100)
    parser.add_argument("--allocations", action="store_true", help="Record sampled live allocation totals by script")
    parser.add_argument("--sharing-focus", action="store_true", help="Also exercise keyboard dismissal in model sharing")
    main(parser.parse_args())
