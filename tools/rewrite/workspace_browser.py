"""Candidate shell across real signed-in pages in a disposable lab."""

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
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("--group", choices=("desktop", "phone", "extended", "cycles", "connection"))
    args = parser.parse_args()
    if not re.fullmatch(r"(?:dial|connection)-[a-z0-9][a-z0-9-]{0,34}", args.evidence):
        parser.error("Choose a fresh evidence directory")
    if args.group == "cycles" and args.engine != "chromium":
        parser.error("Resource sampling requires Chromium")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    bundle = preview_root(args.bundle)
    with TemporaryDirectory(prefix="a3-workspace-browser-") as temporary, database("b") as db:
        work = Path(temporary)
        files = work / "files"
        files.mkdir()
        archive = work / "reference"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        migrate(db, files, "up")
        env = browser_env(lab, args.engine)
        # All synthetic registrations and logins in the viewport matrix share one loopback address.
        with browser_backend(
            db,
            files,
            bundle,
            MAILER_ENABLED="false",
            WEBHOOKS_ENABLED="false",
            RATELIMIT_NOAUTHLIMIT="90",
        ) as origin:
            env.update(
                LAB_ORIGIN=origin,
                NOTEBOOK_EVIDENCE=str(evidence),
                DIAL_GROUP=args.group or "standard",
            )
            script = "site-connection" if args.group == "connection" else "workspace-dial"
            return browser_test(
                origin, f"tests/{script}.mjs", cwd=ROOT / "web", env=env, isolated=True
            )


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
