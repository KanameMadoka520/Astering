"""Run note collaboration browser checks against a disposable candidate database."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from notebook import browser_backend, terminate
from preview import preview_root
from restore import ROOT, candidate_binary, database, verify_lab

SUITES = {
    "members": ("note-members-ui.mjs", (1366, 390, 320)),
    "editing": ("note-editing-ui.mjs", (1440, 390, 320)),
}


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def web_root(bundle, lab):
    path = Path(bundle)
    if not path.is_absolute():
        return preview_root(bundle)
    if path.resolve(strict=True) != path or not path.is_relative_to(lab):
        raise SystemExit("Expected a real web output directory inside the synthetic lab")
    if not (path / "index.html").is_file() or not (path / ".vite/manifest.json").is_file():
        raise SystemExit("Missing synthetic Vite output")
    if any(entry.is_symlink() for entry in path.rglob("*")):
        raise SystemExit("Symlinks are not allowed in lab bundles")
    return path


def run(args):
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    if not re.fullmatch(r"note-[a-z0-9][a-z0-9-]{0,55}", args.evidence):
        raise SystemExit("Expected a new note-* evidence directory name")
    evidence = lab / args.evidence
    evidence.mkdir()
    web = web_root(args.bundle, lab)
    script, widths = SUITES[args.suite]
    (evidence / "build.json").write_text(json.dumps({
        "bundle": args.bundle,
        "engine": args.engine,
        "suite": args.suite,
        "widths": widths,
        "binary_sha256": digest(candidate_binary()),
        "manifest_sha256": digest(web / ".vite/manifest.json"),
    }, indent=2) + "\n")
    env = browser_env(lab, args.engine)
    status = 1
    try:
        with (evidence / "browser.log").open("w") as log:
            for stage, width in zip("abc", widths, strict=True):
                status = 1
                log.write(f"\nViewport {width}\n")
                log.flush()
                with database(stage) as db, TemporaryDirectory(prefix="astering-note-collab-") as temp:
                    files = Path(temp) / "files"
                    files.mkdir()
                    cli(db, files, "migrate", "init")
                    with browser_backend(db, files, web, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
                                         JOBS_AUTOMATIONS="0", JOBS_MAIL="0", JOBS_REMINDERS="0",
                                         JOBS_NOTIFICATION_MAIL="0", JOBS_BARK="0") as origin:
                        env.update(LAB_ORIGIN=origin, NOTEBOOK_EVIDENCE=str(evidence),
                                   NOTEBOOK_WIDTH=str(width))
                        status = subprocess.run(
                            ["node", "tests/" + script], cwd=ROOT / "web", env=env,
                            timeout=150, stdout=log, stderr=subprocess.STDOUT,
                        ).returncode
                if status:
                    break
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
    print(evidence)
    return status


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--suite", choices=tuple(SUITES), default="members")
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(run(parser.parse_args()))
