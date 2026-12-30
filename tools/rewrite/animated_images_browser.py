"""Verify looping GIF uploads and previews against an isolated candidate service."""

import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
from tempfile import TemporaryDirectory
from uuid import uuid4

from browser_env import browser_env
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate, config


def initialize(db, files, account, password):
    env = config(db, files)
    binary = candidate_binary()
    subprocess.run([binary, "migrate", "init"], env=env, check=True, timeout=60)
    user = [binary, "user", "create", "-u", account, "-e", account + "@example.test",
            "--language", "zh-CN", "--password-stdin"]
    subprocess.run(user, input=password + "\n", text=True, env=env, check=True, timeout=30)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path, help="built Svelte client")
    parser.add_argument("evidence", type=Path, help="new directory inside the isolated lab")
    parser.add_argument("--width", type=int, choices=(390, 1366), default=1366)
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    assert web == ROOT / "web/dist" or web.is_relative_to(lab)
    assert (web / ".vite/manifest.json").is_file()
    evidence = args.evidence.resolve()
    assert evidence.is_relative_to(lab)
    evidence.mkdir()
    with database("b") as db, TemporaryDirectory(dir=lab) as temp:
        files = Path(temp) / "files"
        files.mkdir()
        account = "animated-" + uuid4().hex[:12]
        password = secrets.token_urlsafe(24)
        initialize(db, files, account, password)
        with candidate(db, files, WEB_ROOT=str(web), **same_origin()) as site:
            browser = ROOT / "tools/rewrite/animated_images_browser.mjs"
            with browser.open("r", encoding="utf-8") as script:
                subprocess.run(
                    ["node", "--input-type=module", "-e", script.read()],
                    cwd=ROOT / "web",
                    env=browser_env(lab, "chromium"),
                    input=json.dumps(dict(site=site, account=account, password=password,
                                          evidence=str(evidence), width=args.width)),
                    text=True,
                    check=True,
                    timeout=150,
                )


if __name__ == "__main__":
    main()
