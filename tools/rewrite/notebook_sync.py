"""Exercise note synchronization against a disposable candidate database."""

import argparse
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from browser_env import browser_env
from browser_loopback import browser_test
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--before", action="store_true", help="record the unfixed behavior")
    args = parser.parse_args()
    if not re.fullmatch(r"notebook-sync-[a-z0-9][a-z0-9-]{0,32}", args.evidence):
        parser.error("expected a unique notebook-sync evidence directory")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    web = preview_root(args.bundle)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        sql(db, (ROOT / "server/migrations/0009_note_creations.up.sql").read_text())
        with browser_backend(db, files, web) as origin:
            env = browser_env(lab, "chromium")
            env.update(LAB_ORIGIN=origin, NOTEBOOK_EVIDENCE=str(evidence))
            if args.before:
                env["NOTEBOOK_SYNC_BASELINE"] = "1"
            return browser_test(
                origin, "tests/notebook-sync.mjs", cwd=ROOT / "web", env=env, isolated=True,
            )


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
