"""Verify general settings and Bark receipts in independent synthetic databases."""

import argparse
import os
from pathlib import Path
import re
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from preview import preview_root
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("suite", choices=("general", "general-gateway", "bark", "bark-gateway"))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--observe-baseline", action="store_true")
    args = parser.parse_args()
    assert not args.observe_baseline or args.version == "candidate"
    verify_lab()
    assert re.fullmatch(r"settings-receipts-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    web = preview_root(args.bundle)
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    passes = []
    for version in versions:
        output = evidence / version
        output.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, "chromium")
            env.update(
                LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(output), APP_VERSION=version,
                SETTINGS_RECEIPT_SUITE=args.suite, OBSERVE_BASELINE=str(int(args.observe_baseline)),
                SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
            )
            result = subprocess.run(
                ["node", "tests/settings-receipts.mjs"], cwd=ROOT / "web", env=env, timeout=160,
            )
            passes.append(result.returncode == 0)
    return int(not all(passes))


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
