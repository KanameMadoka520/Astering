"""Reproduce concurrent manual list moves with an isolated candidate app."""

import argparse
from hashlib import file_digest
import os
from pathlib import Path
import re
import signal

from browser_apps import app_copy, terminate
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, candidate_binary, verify_lab


def digest(path):
    with Path(path).open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", help="already built candidate bundle in the experiment directory")
    parser.add_argument("evidence", help="unused view-order-* directory name")
    parser.add_argument("--expect", choices=("conflict", "lost-anchor"), default="conflict")
    args = parser.parse_args()
    if not re.fullmatch(r"view-order-[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("Expected an unused view-order-* evidence name")

    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    script = "tests/view-order-race.mjs"
    evidence = lab / args.evidence
    evidence.mkdir()
    print("Server", digest(candidate_binary()), flush=True)
    print("Web manifest", digest(web / ".vite/manifest.json"), flush=True)
    print("Browser steps", digest(ROOT / "web" / script), flush=True)

    with app_copy("candidate", web) as (origin, db):
        env = browser_env(lab, "chromium")
        env.update(
            LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence),
            SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"], VIEW_ORDER_EXPECT=args.expect,
        )
        return browser_test(origin, script, cwd=ROOT / "web", env=env, isolated=True, timeout=100)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
