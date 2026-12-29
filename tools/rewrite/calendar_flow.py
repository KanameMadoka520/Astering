"""Reproduce calendar interactions in disposable .81 and candidate accounts."""

import argparse
import os
from pathlib import Path
import re
import signal
import subprocess

from browser_apps import app_copy
from browser_env import browser_env
from drive_flow import terminate
from preview import preview_root
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument(
        "suite", choices=(
            "schedule", "civil", "advanced", "mixed-week", "month-keys", "connection", "upcoming", "upcoming-page", "upcoming-receipt", "density",
            "workspace", "workspace-empty", "workspace-access", "continuity", "wall-time", "toolbar", "civil-create", "dense-work",
            "short-events", "quarter-hour", "month-keys-widths", "civil-widths", "month-create",
        ),
    )
    parser.add_argument("--version", choices=("legacy", "candidate", "both"), default="both")
    parser.add_argument("--civil-width", type=int, choices=(320, 390, 1440), help="isolate one month or civil date viewport")
    args = parser.parse_args()
    if args.civil_width and args.suite not in {"civil-widths", "month-create"}:
        parser.error("--civil-width requires civil-widths or month-create")
    verify_lab()
    assert re.fullmatch(r"calendar-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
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
                LAB_ORIGIN=origin, LAB_DATABASE=db, CALENDAR_EVIDENCE=str(output),
                SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"], CALENDAR_VERSION=version,
                CALENDAR_SUITE=args.suite, CALENDAR_CIVIL_WIDTH=str(args.civil_width or ""),
            )
            result = subprocess.run(
                ["node", "tests/calendar-flow.mjs"], cwd=ROOT / "web", env=env, timeout=220,
            )
            results.append(result.returncode)
    raise SystemExit(any(results))


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    main()
