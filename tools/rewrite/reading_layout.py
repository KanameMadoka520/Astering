"""Exercise candidate reading layouts against a disposable lab database."""

import argparse
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from audit_http import cli as migrate
from browser_env import browser_env
from browser_loopback import browser_test
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--profile", choices=("tablet", "landscape", "desktop", "empty"))
    parser.add_argument("--observe", action="store_true", help="record baseline failures and keep executing")
    args = parser.parse_args()
    if not re.fullmatch(r"reading-layout-[a-z0-9][a-z0-9-]{0,34}", args.evidence):
        parser.error("expected a unique reading layout evidence directory")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    bundle = preview_root(args.bundle)
    with TemporaryDirectory(prefix="a3-reading-layout-") as temporary, database("b") as db:
        work = Path(temporary)
        files = work / "files"
        files.mkdir()
        archive = work / "reference"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        migrate(db, files, "up")
        env = browser_env(lab, "chromium")
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
            env.update(LAB_ORIGIN=origin, NOTEBOOK_EVIDENCE=str(evidence))
            if args.profile:
                env["READING_LAYOUT_PROFILE"] = args.profile
            if args.observe:
                env["READING_LAYOUT_OBSERVE"] = "1"
            return browser_test(
                origin, "tests/reading-layout.mjs", cwd=ROOT / "web", env=env, isolated=True,
            )


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
