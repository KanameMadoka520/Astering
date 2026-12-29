"""Verify dashboard station identity and project navigation on a disposable web instance."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
import signal

from browser_apps import app_copy, terminate
from browser_env import browser_env
from browser_loopback import browser_test
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("evidence")
    parser.add_argument("--observe", action="store_true", help="capture the original map and destination labels")
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    if not bundle.is_relative_to(lab) or not re.fullmatch(r"station-identity-[a-z0-9-]+", args.evidence):
        parser.error("use an isolated bundle and a unique station-identity evidence name")
    output = lab / args.evidence
    output.mkdir()
    print("Web manifest", sha256((bundle / ".vite/manifest.json").read_bytes()).hexdigest(), flush=True)
    with app_copy("candidate", bundle) as (origin, db):
        env = browser_env(lab, "chromium")
        env.update(
            LAB_ORIGIN=origin, LAB_DATABASE=db, HISTORY_VERSION="candidate", HISTORY_EVIDENCE=str(output),
            SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"], STATION_OBSERVE=str(int(args.observe)),
        )
        return browser_test(origin, "tests/station-identity.mjs", cwd=ROOT / "web", env=env, isolated=True, timeout=160)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
