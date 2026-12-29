"""Capture and summarize the lifecycle of the frozen pw272 Chromium renderer."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from arona_lifecycle import main as lifecycle
from browser_loopback import browser_test
from restore import ROOT

PW272 = "cc50deb3d8368d2c7d236e7e812407e8e3ec42602c61911f2c93ed0723d47d3b"
PREFIX = "arona-lifecycle-retention270-"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", help=f"unique output directory beginning with {PREFIX}")
    parser.add_argument("--cycles", type=int, choices=(2, 120, 360), default=120)
    parser.add_argument("--bounded-network", action="store_true",
                        help="Limit the lifecycle CDP session response buffer")
    args = parser.parse_args()
    if not re.fullmatch(PREFIX + r"[a-z0-9][a-z0-9-]{0,28}", args.evidence):
        parser.error("expected a unique retention evidence directory")
    if os.environ.get("ASTERING_TEST_PROFILE") != "gate270":
        parser.error("expected the gate270 binary")
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    args.web = lab / "pw272-web"
    manifest = args.web / ".vite" / "manifest.json"
    if sha256(manifest.read_bytes()).hexdigest() != PW272:
        parser.error("expected the frozen pw272 Vite manifest")
    args.width = 1440
    args.allocations = args.objects = args.sharing_focus = False
    args.isolated = args.processes = args.pressure = True
    with TemporaryDirectory(prefix="a3-arona-capture-") as temporary:
        def measure(origin, _script, *, env, **kwargs):
            env = {**env, "ARONA_HEAP_PRIVATE_DIR": temporary,
                   "ARONA_HEAP_BOUNDED_NETWORK": str(int(args.bounded_network))}
            return browser_test(origin, "tests/arona-retention.mjs", env=env, **kwargs)

        lifecycle(args, run_browser=measure)
        private = Path(temporary)
        files = sorted(private.glob("*.heapsnapshot"))
        assert files and all(path.stat().st_size > 0 for path in files)
        print(f"Analyzing {len(files)} temporary snapshots ({sum(path.stat().st_size for path in files):,} bytes)", flush=True)
        subprocess.run(
            ["node", "tests/arona-retention-analyze.mjs", temporary,
             str(lab / args.evidence / "retention-summary.json")],
            cwd=ROOT / "web", check=True, timeout=160,
        )


if __name__ == "__main__":
    os.umask(0o077)
    main()
