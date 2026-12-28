"""Exercise the .81 Arona controls on an independent copy of the synthetic database."""

import json
import os
from pathlib import Path
import subprocess
import sys

from browser_apps import app_copy
from browser_env import browser_env
from restore import ROOT, verify_lab
from traffic_http import sql


def main(evidence_name, suite="controls"):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert evidence_name.startswith("arona-legacy-") and Path(evidence_name).name == evidence_name
    assert suite in ("controls", "dock", "pending-draft", "compass-edit")
    evidence = lab / evidence_name
    evidence.mkdir()
    engine = "chromium"
    with app_copy("legacy", None) as (base, db):
        uid = sql(db, "SELECT id FROM users WHERE username='reader'")
        users = [{"username": "reader", "password": os.environ["LAB_LOGIN"], "uid": int(uid)}]
        subprocess.run(
            ["node", f"tests/arona-legacy-{suite}.mjs"], cwd=ROOT / "web",
            input=json.dumps(dict(base=base, users=users, evidence=str(evidence), engine=engine)),
            env=browser_env(lab, engine), text=True, timeout=100, check=True,
        )


if __name__ == "__main__":
    main(*sys.argv[1:])
