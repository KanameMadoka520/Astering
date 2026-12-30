"""Two real browser sessions against a disposable migrated database.

Use tools/rewrite/lab run, A3_WEB and an empty PREFS_EVIDENCE location in
ASTERING_LAB_DIR. No real accounts or external model requests are used.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from browser_env import browser_env
from entry_contract import call, signup
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
import traffic_http


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    evidence = Path(os.environ["PREFS_EVIDENCE"]).resolve()
    engine = os.environ.get("ENGINE", "chromium")
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab) and not evidence.is_relative_to(web)
    evidence.mkdir(mode=0o700)
    binary = (args.binary or candidate_binary()).resolve(strict=True)
    assert binary.is_file() and os.access(binary, os.X_OK)
    traffic_http.BIN = binary
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="preferences-cloud-") as tmp, database("c") as db:
        files = Path(tmp) / "files"
        files.mkdir()
        for action in ("init", "up"):
            subprocess.run([binary, "migrate", action], env=traffic_http.config(db, files),
                           check=True, capture_output=True, timeout=140)
        users = [dict(signup(), language="en") for _ in range(2)]
        with traffic_http.candidate(db, files, **settings) as base:
            for user in users:
                user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
        with traffic_http.candidate(db, files, **settings, **same_origin()) as base:
            payload = dict(base=base, users=users, evidence=str(evidence), engine=engine)
            subprocess.run(["node", "tests/user_preferences.mjs"], cwd=ROOT / "web",
                           env=browser_env(lab, engine), timeout=195, check=True, text=True,
                           input=json.dumps(payload))


if __name__ == "__main__":
    main()
