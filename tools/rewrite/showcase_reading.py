"""Verify anonymous showcase reading on a disposable, loopback-only service."""

import argparse
from hashlib import sha256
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("--observe", action="store_true", help="record baseline failures without stopping")
    args = parser.parse_args()
    if not re.fullmatch(r"showcase-reading-[a-z0-9][a-z0-9-]{0,29}", args.evidence):
        parser.error("expected a unique reading evidence directory")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    bundle = preview_root(args.bundle)
    for path in (candidate_binary(), bundle / "index.html", bundle / ".vite" / "manifest.json"):
        print(path.name, sha256(path.read_bytes()).hexdigest(), flush=True)
    with TemporaryDirectory(prefix="a3-showcase-reading-") as temporary, database("b") as db:
        files = Path(temporary)
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        env = browser_env(lab, args.engine)
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
            env.update(LAB_ORIGIN=origin, SHOWCASE_READING_OUTPUT=str(evidence),
                       SHOWCASE_READING_OBSERVE=str(int(args.observe)))
            return browser_test(origin, "tests/showcase-reading.mjs", cwd=ROOT / "web", env=env, isolated=True)


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
