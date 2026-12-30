"""Check real HTTP caching and visible images in an isolated board, with no request interception."""

import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from note_members_ui import digest, web_root
from notebook import browser_backend, terminate
from restore import ROOT, candidate_binary, database, verify_lab


def run(args):
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    if not re.fullmatch(r"images-[a-z0-9][a-z0-9-]{0,55}", args.evidence):
        raise SystemExit("Expected a new images-* evidence directory")
    folder = lab / args.evidence
    folder.mkdir()
    bundle = web_root(args.bundle, lab)
    widths = (1440, 390, 320)
    env = browser_env(lab, args.engine)
    (folder / "build.json").write_text(json.dumps({
        "engine": args.engine,
        "widths": widths,
        "binary_sha256": digest(candidate_binary()),
        "index_sha256": digest(bundle / "index.html"),
    }, indent=2) + "\n")
    with database("a") as db, TemporaryDirectory(prefix="astering-images-") as temp:
        files = Path(temp) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        with browser_backend(db, files, bundle, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
                             JOBS_AUTOMATIONS="0", JOBS_MAIL="0", JOBS_REMINDERS="0",
                             JOBS_NOTIFICATION_MAIL="0", JOBS_BARK="0") as origin:
            for width in widths:
                env.update(LAB_ORIGIN=origin, NOTEBOOK_EVIDENCE=str(folder), BOARD_WIDTH=str(width))
                with (folder / f"{width}.log").open("w") as log:
                    subprocess.run(
                        ["node", "tests/board-image-stability.mjs"], env=env, cwd=ROOT / "web",
                        stdout=log, stderr=subprocess.STDOUT, timeout=100, check=True,
                    )
                print(f"PASS {args.engine} {width}")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    signal.signal(signal.SIGTERM, terminate)
    run(parser.parse_args())
