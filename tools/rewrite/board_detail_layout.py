"""Compare board detail layouts using a fresh synthetic database and a loopback browser."""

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
    parser.add_argument("--record", action="store_true", help="capture reference layout without its new requirements")
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    if not re.fullmatch(r"board-detail-layout-[a-z0-9-]+", args.evidence):
        parser.error("Evidence name must start with board-detail-layout-")
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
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
            origin, "tests/board-detail-layout.mjs", cwd=ROOT / "web",
            env=browser_env(lab, args.engine), isolated=True, payload=payload,
        )


if __name__ == "__main__":
    raise SystemExit(main())
