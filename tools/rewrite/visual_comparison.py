"""Capture comparable local gestures in the archived reference and candidate workbench."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from browser_loopback import browser_test
from restore import ROOT, verify_lab


TEST = "tests/visual-comparison.mjs"
REFERENCE = "bf356537acc4a16eaa1f3c57a5946316db4f0755"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", help="path to an isolated candidate bundle, or 'reference'")
    parser.add_argument("evidence")
    parser.add_argument("--observe", action="store_true", help="record a pre-fix comparison without asserting the repair")
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    if not re.fullmatch(r"visual-comparison-[a-z0-9-]+", args.evidence):
        parser.error("use a unique, private visual-comparison evidence name")
    evidence = lab / args.evidence
    evidence.mkdir()
    env = browser_env(lab, "chromium")
    env.update(HISTORY_EVIDENCE=str(evidence), VISUAL_OBSERVE=str(int(args.observe)))
    if args.bundle == "reference":
        reference = lab / "yhmx"
        commit = subprocess.check_output(["git", "-C", reference, "rev-parse", "HEAD"], text=True).strip()
        if commit != REFERENCE or not (reference / "dist/app.js").is_file():
            parser.error("the local reference must have the archived commit and its existing built files")
        print("Reference", commit, sha256((reference / "dist/app.js").read_bytes()).hexdigest(), flush=True)
        env["VISUAL_REFERENCE"] = str(reference)
        return subprocess.run(
            ["unshare", "-n", "bash", "-c", 'ip link set lo up && exec node "$1"', "--", TEST],
            cwd=ROOT / "web", env=env, timeout=160,
        ).returncode
    bundle = Path(args.bundle).resolve(strict=True)
    if not bundle.is_relative_to(lab):
        parser.error("use a candidate bundle inside the lab")
    print("Candidate", sha256((bundle / ".vite/manifest.json").read_bytes()).hexdigest(), flush=True)
    with app_copy("candidate", bundle) as (origin, db):
        env.update(
            LAB_ORIGIN=origin, LAB_DATABASE=db, HISTORY_VERSION="candidate",
            SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
        )
        return browser_test(origin, TEST, cwd=ROOT / "web", env=env, isolated=True, timeout=160)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
