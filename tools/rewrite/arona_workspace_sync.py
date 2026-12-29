"""Verify live workspace updates from a disposable Arona tool session."""

import argparse
import json
import os
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate

FIXTURES = Path(__file__).parent
CONNECTION = "arona-fixture"
SUITES = {
    "calendar": ("arona_board_background_peer.py", "workspace-sync", ["ready"] + [
        "full-page run waits for the board to open", "background project task change verified",
    ] * 2),
    "directory": ("arona_workspace_directory_peer.py", "workspace-directory", [
        "ready", "catalogue project discovery", "catalogue project verified", "notes project discovery",
        "notes project verified", "declined project discovery", "declined project refused",
    ]),
}


def main(args):
    verify_lab()
    assert not args.retry_views or args.suite == "calendar"
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(args.web).resolve(strict=True)
    evidence = lab / args.evidence
    assert evidence.name == args.evidence and args.evidence.startswith("arona-workspace-sync-")
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    evidence.mkdir(mode=0o700)
    print(f"Workspace sync {args.suite}, {candidate_binary().parent.name}, {web.name}, "
          f"{args.engine} {args.width}", flush=True)
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="a3-arona-workspace-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        users = [dict(signup(), language="en") for _ in range(2)]
        with candidate(db, files, **settings) as start:
            for user in users:
                user["uid"] = call(start + "/api", "/register", 201, data=user)["id"]
        secret = secrets.token_hex(32)
        common = (FIXTURES / "providers/arona_peer.py").read_bytes()
        peer, script, expected = SUITES[args.suite]
        program = (FIXTURES / peer).read_text()
        with private_peer(work, DOMAIN, program, dict(token=secret.encode(), common=common)) as (host, events, mode):
            connection = dict(id=CONNECTION, name="Workspace survey model", model="arona-lab", kind="chat",
                              protocol="openai-chat", base_url=BASE, api_key=secret)
            pinned = dict(user_id=users[0]["uid"], connection_id=CONNECTION, protocol=connection["protocol"],
                          base_url=BASE, address=host, ca_pem=(work / "ca.crt").read_text())
            env = browser_env(lab, args.engine)
            if args.retry_views:
                env["ARONA_RETRY_VIEWS"] = "1"
            env.update(ARONA_PRIVATE_MODE=str(mode), ARONA_WORKSPACE_WIDTH=str(args.width))
            with candidate(db, files, **settings, **same_origin(), MODEL_PRIVATE_UPSTREAMS=json.dumps([pinned])) as base:
                credentials = {field: users[0][field] for field in ("username", "password")}
                token = call(base + "/api", "/login", data=credentials)["token"]
                call(base + "/api", "/ai/settings", token=token,
                     data=dict(connections=[connection], assistant=CONNECTION))
                try:
                    rc = browser_test(base, f"tests/arona-live-{script}.mjs", cwd=ROOT / "web", env=env,
                                      isolated=args.engine == "chromium", timeout=74,
                                      payload=json.dumps(dict(base=base, users=users, evidence=str(evidence),
                                                              engine=args.engine)))
                finally:
                    print("Isolated provider checkpoints:", ", ".join(events()), flush=True)
                if rc:
                    raise SystemExit(rc)
                assert events() == expected


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web")
    parser.add_argument("evidence")
    parser.add_argument("--engine", choices=("chromium", "webkit"), default="chromium")
    parser.add_argument("--width", type=int, choices=(390, 1440), default=1440)
    parser.add_argument("--retry-views", action="store_true")
    parser.add_argument("--suite", choices=tuple(SUITES), default="calendar")
    main(parser.parse_args())
