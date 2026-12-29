"""Exercise the language picker and its network failure paths before login."""

import argparse
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, database, verify_lab
from traffic_http import candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = Path(os.environ["UI_EVIDENCE"])
    if evidence.parent != lab or evidence.exists() or evidence.is_symlink():
        raise SystemExit("Require a fresh lab output path")
    evidence.mkdir(mode=0o700)
    web = preview_root(args.bundle)
    options = dict(
        WEB_ROOT=str(web),
        SERVICE_ENABLEREGISTRATION="false",
        MAILER_ENABLED="false",
        WEBHOOKS_ENABLED="false",
        JOBS_AUTH_MAINTENANCE="0",
        JOBS_AUTOMATIONS="0",
        JOBS_MAIL="0",
        JOBS_NOTIFICATION_MAIL="0",
        JOBS_REMINDERS="0",
        JOBS_BARK="0",
    )
    with TemporaryDirectory(prefix="locale-", dir=lab) as temp, database("b") as db:
        files = Path(temp) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with candidate(db, files, **options, **same_origin()) as origin:
            return browser_test(
                origin,
                "tests/locale-login.mjs",
                cwd=ROOT / "web",
                env=browser_env(lab, args.engine),
                isolated=True,
                timeout=140,
                payload=json.dumps(dict(origin=origin, evidence=str(evidence))),
            )


if __name__ == "__main__":
    raise SystemExit(main())
