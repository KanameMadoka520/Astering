"""Exercise oversized calendar toolbar controls in a disposable, loopback-only browser."""

import argparse
import json
import os
from pathlib import Path
import re

from browser_apps import app_copy
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("--record", action="store_true", help="save before-state findings without requiring the repair")
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    if not re.fullmatch(r"calendar-toolbar-text-[a-z0-9-]+", args.evidence):
        parser.error("Evidence directory must start with calendar-toolbar-text-")
    output = lab / args.evidence
    output.mkdir()
    with app_copy("candidate", preview_root(args.bundle)) as (origin, _):
        payload = json.dumps({
            "origin": origin,
            "password": os.environ["LAB_LOGIN"],
            "output": str(output),
            "record": args.record,
        })
        return browser_test(
            origin, "tests/calendar-toolbar-text.mjs", cwd=ROOT / "web",
            env=browser_env(lab, args.engine), isolated=True, payload=payload,
        )


if __name__ == "__main__":
    raise SystemExit(main())
