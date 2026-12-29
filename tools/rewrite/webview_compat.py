"""Run the WebView feature compatibility journey on a disposable Rust instance."""

import argparse
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from audit_http import cli as migrate
from browser_accounts import proxy
from browser_env import browser_env
from browser_loopback import browser_test
from identity_contract import LIMITS
from notice_flow import address
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--mode", choices=("both", "native", "missing", "note-retry"), default="both")
    args = parser.parse_args()
    if not re.fullmatch(r"webview-compat-[a-z0-9][a-z0-9-]{0,32}", args.evidence):
        parser.error("expected a unique webview-compat evidence directory")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    web = preview_root(args.bundle)

    with TemporaryDirectory(prefix="a3-webview-compat-") as temporary, database("b") as db:
        work = Path(temporary)
        files = work / "files"
        files.mkdir()
        archive = work / "reference"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        migrate(db, files, "up")
        host = address()
        origin = "https://" + host
        env = browser_env(lab, args.engine)
        env.update(LAB_ORIGIN=origin, WEBVIEW_EVIDENCE=str(evidence), WEBVIEW_MODE=args.mode)
        with candidate(
            db, files, SERVICE_PUBLICURL=origin + "/", WEB_ROOT=str(web),
            SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false", **LIMITS,
        ) as upstream:
            with proxy(work, int(host.split(":")[1]), upstream, note_read_fault=args.mode == "note-retry"):
                return browser_test(
                    origin, "tests/webview-compat.mjs", cwd=ROOT / "web", env=env, isolated=True,
                )


if __name__ == "__main__":
    os.umask(0o077)
    raise SystemExit(main())
