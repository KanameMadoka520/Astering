"""Exercise live viewport changes on a frozen build with a disposable database."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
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
    parser.add_argument("engine", choices=("webkit", "chromium", "firefox"))
    parser.add_argument("suite", choices=("calendar", "calendar-detail", "history", "milestones"))
    args = parser.parse_args()
    if not re.fullmatch(r"resize-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("Expected a unique resize-flow evidence name")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = preview_root(args.bundle)
    evidence = lab / args.evidence
    evidence.mkdir()
    for path in (candidate_binary(), bundle / "index.html", bundle / ".vite" / "manifest.json"):
        print(path.name, sha256(path.read_bytes()).hexdigest(), flush=True)
    with TemporaryDirectory(prefix="a3-resize-flow-", dir=lab) as temp, database("b") as db:
        files = Path(temp)
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        env = browser_env(lab, args.engine)
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
            env.update(LAB_ORIGIN=origin, RESIZE_SUITE=args.suite, RESIZE_OUTPUT=str(evidence))
            return browser_test(origin, "tests/resize-flow.mjs", cwd=ROOT / "web", env=env, isolated=True)


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
