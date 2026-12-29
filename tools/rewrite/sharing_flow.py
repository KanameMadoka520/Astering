"""Run sharing journeys against the normal Rust and Svelte applications in the lab."""

import argparse
from contextlib import nullcontext
import json
import os
from pathlib import Path
import socket
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_accounts import proxy
from browser_env import browser_env
from entry_contract import call, signup
from restore import ROOT, database, verify_lab
from traffic_http import candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", choices=("guest", "project", "team", "accounts"))
    parser.add_argument("bundle", type=Path)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("--project-case", choices=("grant-conflict", "grant-conflict-zh"))
    parser.add_argument("--guest-receipt-view", choices=("list", "table", "gantt", "member"))
    parser.add_argument("--expect-guest-create-duplicate", action="store_true", help="Reproduce the older app defect")
    args = parser.parse_args()
    if args.guest_receipt_view and args.suite != "guest":
        parser.error("--guest-receipt-view requires the guest suite")
    if args.expect_guest_create_duplicate and not args.guest_receipt_view:
        parser.error("--expect-guest-create-duplicate requires --guest-receipt-view")
    if args.project_case and args.suite != "project":
        parser.error("--project-case requires the project suite")
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    evidence = args.evidence.resolve()
    assert bundle != lab and bundle.is_relative_to(lab) and (bundle / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in bundle.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir()
    with database("c") as db, TemporaryDirectory(prefix="a3-sharing-") as temporary:
        files = Path(temporary) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        users = [dict(signup(), language="en") for _ in range(4)]
        account_host = {}
        if args.suite == "accounts":
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                port = listener.getsockname()[1]
            origin = f"https://127.0.0.1:{port}"
            account_host = dict(
                SERVICE_PUBLICURL=origin + "/", SERVICE_IPEXTRACTIONMETHOD="xff",
                SERVICE_TRUSTEDPROXIES="127.0.0.1/32",
            )
        with candidate(
            db, files, WEB_ROOT=str(bundle), SERVICE_ENABLEREGISTRATION="true",
            SERVICE_ENABLELINKSHARING="true", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
            RATELIMIT_NOAUTHLIMIT="90", **account_host,
        ) as base:
            for user in users:
                user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
            trust = proxy(Path(temporary), port, base) if account_host else nullcontext()
            with trust:
                value = dict(
                    base=origin if account_host else base, evidence=str(evidence), users=users, engine=args.engine,
                )
                env = browser_env(lab, args.engine)
                if args.project_case:
                    env["SHARING_PROJECT_CASE"] = args.project_case
                test = f"tests/sharing-flow-{args.suite}.mjs"
                if args.guest_receipt_view:
                    test = "tests/sharing-flow-guest-receipt.mjs"
                    env["GUEST_RECEIPT_VIEW"] = args.guest_receipt_view
                    env["EXPECT_GUEST_CREATE_DUPLICATE"] = str(int(args.expect_guest_create_duplicate))
                result = subprocess.run(
                    ["node", test],
                    input=json.dumps(value), text=True, env=env,
                    cwd=ROOT / "web", timeout=240, check=False,
                )
                return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
