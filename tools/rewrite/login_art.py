"""Check login art, layout and network with the release app on an isolated local link."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from browser_env import browser_env
from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, candidate_binary, database, dump, restore, verify_lab
from traffic_http import candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = preview_root(args.bundle)
    assert candidate_binary().parent.name.startswith("opt")
    assert re.fullmatch(r"login-art-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = lab / args.evidence
    evidence.mkdir()
    artwork = sha256((ROOT / "web/src/art/scene-01.webp").read_bytes()).hexdigest()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        with candidate(db, root, WEB_ROOT=str(bundle)) as origin:
            return browser_test(
                origin,
                "tests/login-art.mjs",
                cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                isolated=True,
                timeout=115,
                payload=json.dumps(dict(base=origin, folder=str(evidence), hash=artwork)),
            )


if __name__ == "__main__":
    raise SystemExit(main())
