"""Exercise the recorder with synthetic PCM and a disposable notebook database."""

import argparse
import os
import re
from pathlib import Path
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
    parser.add_argument("--profile", choices=("desktop", "phone"), required=True)
    parser.add_argument("--observe", action="store_true", help="keep recording baseline failures")
    args = parser.parse_args()
    if not re.fullmatch(r"notebook-instrument-[a-z0-9][a-z0-9-]{0,29}", args.evidence):
        parser.error("expected a unique instrument evidence directory")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    bundle = preview_root(args.bundle)
    with TemporaryDirectory(prefix="a3-instrument-") as temporary, database("b") as db:
        work = Path(temporary)
        files = work / "files"
        files.mkdir()
        archive = work / "reference"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        migrate(db, files, "up")
        env = browser_env(lab, "chromium")
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
            env.update(
                LAB_ORIGIN=origin,
                NOTEBOOK_EVIDENCE=str(evidence),
                INSTRUMENT_PROFILE=args.profile,
                INSTRUMENT_OBSERVE=str(int(args.observe)),
            )
            return browser_test(origin, "tests/notebook-instrument.mjs", cwd=ROOT / "web", env=env, isolated=True)


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
