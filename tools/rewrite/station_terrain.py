"""Exercise the dashboard's live terrain on an isolated candidate database."""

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
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    if not bundle.is_relative_to(lab) or not re.fullmatch(r"station-terrain-[a-z0-9-]+", args.evidence):
        parser.error("use an isolated bundle and a unique station-terrain evidence name")
    output = lab / args.evidence
    output.mkdir()
    print("Web manifest", sha256((bundle / ".vite/manifest.json").read_bytes()).hexdigest(), flush=True)
    with app_copy("candidate", bundle) as (origin, db):
        env = browser_env(lab, "chromium")
        env.update(
            LAB_ORIGIN=origin, LAB_DATABASE=db, HISTORY_VERSION="candidate", HISTORY_EVIDENCE=str(output),
            SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
        )
        return browser_test(origin, "tests/station-terrain.mjs", cwd=ROOT / "web", env=env, isolated=True, timeout=215)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
