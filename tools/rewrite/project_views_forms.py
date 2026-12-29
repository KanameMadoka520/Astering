"""Verify project view forms in separate synthetic .81 and candidate copies."""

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
    parser.add_argument("suite", choices=("search", "recovery", "concurrent", "creation-receipt"))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"project-views-forms-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    web = preview_root(args.bundle)
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    results = []
    for version in versions:
        output = evidence / version
        output.mkdir()
        with app_copy(version, web) as (origin, db):
            env = browser_env(lab, "chromium")
            env.update(
                LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(output), APP_VERSION=version,
                PROJECT_FORM_SUITE=args.suite, SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
            )
            result = subprocess.run(
                ["node", "tests/project-views-forms.mjs"], cwd=ROOT / "web", env=env, timeout=160,
            )
            results.append(result.returncode)
    return int(any(results))


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
