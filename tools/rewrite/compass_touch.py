"""Film a real phone-sized reading journey with a fresh, isolated Rust database."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory

from account_flow import terminate
from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, candidate_binary, database, dump, restore, verify_lab
from traffic_http import candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--width", type=int, choices=(320, 390), required=True)
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = preview_root(args.bundle)
    binary = candidate_binary()
    assert binary.parent.name.startswith("opt")
    assert re.fullmatch(r"compass-touch-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = lab / args.evidence
    evidence.mkdir()
    artifacts = dict(profile=binary.parent.name, web=args.bundle, width=args.width)
    for name, path in (("app", binary), ("manifest", bundle / ".vite/manifest.json")):
        with path.open("rb") as source:
            artifacts[name] = file_digest(source, "sha256").hexdigest()
    (evidence / "artifacts.json").write_text(json.dumps(artifacts, indent=2) + "\n")

    status = 1
    try:
        with database("b") as db, TemporaryDirectory() as work:
            root = Path(work)
            archive = root / "base"
            restore(db, archive, dump("reference", archive))
            archive.unlink()
            files = root / "files"
            files.mkdir()
            with candidate(
                db, files, WEB_ROOT=str(bundle), SERVICE_ENABLEREGISTRATION="true"
            ) as origin:
                env = browser_env(lab, "chromium")
                env.update(
                    COMPASS_EVIDENCE=str(evidence),
                    ENGINE="chromium",
                    SUITE="touch-video",
                    COMPASS_WIDTH=str(args.width),
                    LAB_ORIGIN=origin,
                    LAB_DATABASE=db,
                )
                status = browser_test(
                    origin,
                    "tests/compass-design.mjs",
                    cwd=ROOT / "web",
                    env=env,
                    isolated=True,
                    timeout=180,
                )
        return status
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    raise SystemExit(main())
