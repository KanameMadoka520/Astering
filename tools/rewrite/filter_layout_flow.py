"""Reproduce the private saved-filter views path using disposable .81 and Rust services."""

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
    parser.add_argument("web", type=Path)
    parser.add_argument("evidence")
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--width", type=int, choices=(390, 1440), default=1440)
    parser.add_argument("--observe", action="store_true", help="Expect the candidate's original missing route")
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    if not web.is_relative_to(lab) or not re.fullmatch(r"filter-layout-[a-z0-9-]+", args.evidence):
        parser.error("use the isolated bundle and a unique filter-layout evidence name")
    evidence = lab / args.evidence
    evidence.mkdir()
    print("Web manifest", sha256((web / ".vite/manifest.json").read_bytes()).hexdigest(), flush=True)
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    status = 0
    for version in versions:
        folder = evidence / version
        folder.mkdir()
        with app_copy(version, web) as (origin, _):
            browser = browser_env(lab, "chromium")
            browser.update(LAB_ORIGIN=origin, APP_EVIDENCE=str(folder), APP_VERSION=version,
                           FILTER_LAYOUT_WIDTH=str(args.width), FILTER_LAYOUT_OBSERVE=str(int(args.observe)),
                           SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"])
            result = browser_test(
                origin, "tests/filter-layout-flow.mjs", cwd=ROOT / "web",
                env=browser, isolated=True, timeout=100,
            )
            print("Result", version, result, flush=True)
            status = status or result
    return status


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
