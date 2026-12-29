"""Verify anonymous schedule controls with a disposable publication."""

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
from restore import ROOT, candidate_binary, database, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--baseline", action="store_true")
    mode.add_argument("--reading-regression", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"showcase-compact-[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("Use a unique showcase-compact evidence name")
    if args.reading_regression and args.engine == "firefox":
        parser.error("The existing reading regression supports Chromium and WebKit")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.absolute()
    assert bundle.is_relative_to(lab) and bundle != lab and bundle.resolve(strict=True) == bundle
    assert bundle.is_dir() and not any(item.is_symlink() for item in bundle.rglob("*"))
    evidence = lab / args.evidence
    evidence.mkdir()
    for path in (candidate_binary(), bundle / "index.html", bundle / ".vite" / "manifest.json"):
        print(path.name, sha256(path.read_bytes()).hexdigest(), flush=True)
    with TemporaryDirectory(prefix="a3-showcase-compact-", dir=lab) as temp, database("b") as db:
        files = Path(temp)
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        env = browser_env(lab, args.engine)
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
            env.update(LAB_ORIGIN=origin)
            if args.reading_regression:
                env["SHOWCASE_READING_OUTPUT"] = str(evidence)
                script = "tests/showcase-reading.mjs"
            else:
                env.update(
                    SHOWCASE_COMPACT_OUTPUT=str(evidence),
                    SHOWCASE_COMPACT_BASELINE=str(int(args.baseline)),
                )
                script = "tests/showcase-compact.mjs"
            return browser_test(origin, script, cwd=ROOT / "web", env=env, isolated=True)


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
