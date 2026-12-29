"""Measure reading and input contrast in one frozen browser build and synthetic lab."""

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
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("--theme", choices=("light", "dark", "stars"))
    parser.add_argument("--width", type=int, choices=(320, 390, 1366))
    parser.add_argument("--view", choices=("notes", "compass", "calendar", "history"))
    parser.add_argument("--search-layout", action="store_true", help="Check all three search prompts in English and Chinese")
    parser.add_argument("--isolated-pages", action="store_true", help="Open each module in its own tab")
    args = parser.parse_args()
    if args.search_layout and args.view == "calendar":
        parser.error("Calendar has no search prompt in this suite")
    if not re.fullmatch(r"reading-contrast-[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("Expected a unique reading-contrast evidence name")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    bundle = preview_root(args.bundle)
    for path in (candidate_binary(), bundle / "index.html", bundle / ".vite" / "manifest.json"):
        print(path.name, sha256(path.read_bytes()).hexdigest(), flush=True)
    with TemporaryDirectory(prefix="a3-reading-contrast-", dir=lab) as temp, database("b") as db:
        files = Path(temp)
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        env = browser_env(lab, args.engine)
        env.update(
            CONTRAST_OUTPUT=str(evidence),
            CONTRAST_THEME=args.theme or "",
            CONTRAST_WIDTH=str(args.width or ""),
            CONTRAST_VIEW=args.view or "",
            CONTRAST_SEARCH_LAYOUT="1" if args.search_layout else "",
            CONTRAST_ISOLATED_PAGES="1" if args.isolated_pages else "",
        )
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false") as origin:
            env["LAB_ORIGIN"] = origin
            return browser_test(origin, "tests/reading-contrast.mjs", cwd=ROOT / "web", env=env, isolated=True, timeout=300)


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
