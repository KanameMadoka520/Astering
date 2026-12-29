"""Verify navigation keys, table dates and saved column rules in disposable apps."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from restore import ROOT, verify_lab
from traffic_http import sql


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--compare", action="store_true", help="also verify the .81 reference")
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    output = args.evidence.resolve()
    assert bundle.is_relative_to(lab) and output.is_relative_to(lab) and lab not in (bundle, output)
    manifest = bundle / ".vite/manifest.json"
    assert (bundle / "index.html").is_file() and manifest.is_file()
    assert all(not path.is_symlink() and (path.is_dir() or path.is_file()) for path in bundle.rglob("*"))
    output.mkdir()
    test = (ROOT / "web/tests/experience-retention.mjs").read_bytes()
    print("Browser steps", sha256(test).hexdigest(), flush=True)
    print("Web", sha256(manifest.read_bytes()).hexdigest(), flush=True)
    versions = ("legacy", "candidate") if args.compare else ("candidate",)
    results = []
    for version in versions:
        evidence = output / version
        evidence.mkdir()
        with app_copy(version, bundle) as (origin, db):
            # Keep the workspace empty except for this scenario's project and tasks.
            assert sql(db, """
                INSERT INTO users(username,password,email,issuer,language,created,updated)
                SELECT 'parity343', password, 'parity343@example.test','local','en',now(),now()
                FROM users WHERE username='reader' RETURNING 1
                """) == "1"
            env = browser_env(lab, args.engine)
            env.update(
                LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(evidence), APP_VERSION=version,
                SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
            )
            result = subprocess.run(
                ["node", "--input-type=module", "-"], cwd=ROOT / "web", env=env, input=test, timeout=100,
            )
            results.append(result.returncode)
            print("Result", version, args.engine, result.returncode, flush=True)
    return int(any(results))


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
