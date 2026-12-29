"""Exercise board task creation receipts on a disposable, loopback-only service."""

import argparse
from hashlib import file_digest
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, candidate_binary, database, verify_lab

BASE_BINARY = "1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648"
BASE_MANIFEST = "35845cd11e1fa5e8183358f2643d462eebd6a91c6b2b10ec7eaa2edfd919cceb"


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--width", type=int, choices=(390, 1366), required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--baseline", action="store_true", help="assert the opt304/pw314wp baseline behavior")
    mode.add_argument("--fallback", action="store_true", help="assert the new composer on a service without receipts")
    args = parser.parse_args()
    if not re.fullmatch(r"board-creation-[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("expected a unique board-creation evidence directory")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = preview_root(args.bundle)
    binary = digest(candidate_binary())
    manifest = digest(bundle / ".vite" / "manifest.json")
    if args.baseline and (binary, manifest) != (BASE_BINARY, BASE_MANIFEST):
        parser.error("--baseline requires the exact frozen opt304 and pw314wp")
    print(f"binary {binary}\nmanifest {manifest}", flush=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    status = 1
    try:
        with TemporaryDirectory(prefix="a3-board-creation-") as temporary, database("b") as db:
            files = Path(temporary)
            cli(db, files, "migrate", "init")
            cli(db, files, "migrate", "up")
            env = browser_env(lab, "chromium")
            with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
                env.update(LAB_ORIGIN=origin, BOARD_CREATION_OUTPUT=str(evidence),
                           BOARD_CREATION_WIDTH=str(args.width), BOARD_CREATION_BASELINE=str(int(args.baseline)),
                           BOARD_CREATION_FALLBACK=str(int(args.fallback)))
                result = browser_test(origin, "tests/board-creation.mjs", cwd=ROOT / "web", env=env, isolated=True)
        status = result
        return status
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n", encoding="utf-8")


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
