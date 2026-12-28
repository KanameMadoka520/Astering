"""Verify administration UI writes and resource isolation on disposable .81 and Rust services."""

import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory

from access_flow import candidate_with_flags, previous_with_flags
from browser_env import browser_env
from identity_contract import LIMITS
from notebook import terminate
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql


def version_run(args, version, evidence, folder):
    with TemporaryDirectory(prefix="a3-site-accounts-") as directory, database("b") as db:
        root = Path(directory)
        store = root / "files"
        store.mkdir()
        archive = root / "reference"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        uid = sql(db, "SELECT id FROM users WHERE username='mapper'")
        assert uid.isdigit()
        flags = dict(SUPERADMIN_IDS=uid, **LIMITS)
        backend = (previous_with_flags(db, flags) if version == "legacy" else
                   candidate_with_flags(db, store, args.bundle, flags))
        with ExitStack() as stack:
            origin, _ = stack.enter_context(backend)
            limited = None
            if args.suite == "races":
                limited_store = root / "limited-files"
                limited_store.mkdir()
                restricted = (previous_with_flags(db, LIMITS) if version == "legacy" else
                              candidate_with_flags(db, limited_store, args.bundle, LIMITS))
                limited, _ = stack.enter_context(restricted)
            output = evidence / version
            output.mkdir()
            return subprocess.run(
                ["node", "tests/account-flow-site.mjs"], cwd=ROOT / "web",
                env=browser_env(folder, "chromium"), text=True, timeout=220,
                input=json.dumps(dict(origin=origin, output=str(output), version=version,
                                      limited=limited, suite=args.suite,
                                      password=os.environ["LAB_LOGIN"], width=args.width)),
            ).returncode


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("width", type=int, choices=(390, 1440))
    parser.add_argument("--suite", choices=("lifecycle", "races"), default="lifecycle")
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"account-flow-site-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = folder / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    raise SystemExit(any([version_run(args, version, evidence, folder) for version in versions]))
