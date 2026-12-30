"""Compare history workflows in the two isolated browsers and services."""

import argparse
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory

from access_flow import candidate_with_flags
from account_flow import browser_origin, terminate
from browser_env import browser_env
from browser_loopback import browser_test
from identity_contract import LIMITS
from restore import ROOT, database, dump, old, restore, verify_lab


def run(version, args, evidence):
    env = browser_env(evidence.parent, args.engine)

    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "seed"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        output = evidence / version
        output.mkdir()
        env.update(
            LAB_DATABASE=db, ENGINE=args.engine, HISTORY_VERSION=version,
            HISTORY_EVIDENCE=str(output), SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
        )

        def browser(origin):
            return browser_test(
                origin, f"tests/history-journey-{args.suite}.mjs", cwd=ROOT / "web",
                env={**env, "LAB_ORIGIN": origin}, isolated=True, timeout=360,
            )

        if version == "legacy":
            with old(db, files) as service, browser_origin(service) as origin:
                return browser(origin)
        with candidate_with_flags(db, files, args.bundle, LIMITS) as (origin, _):
            return browser(origin)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("bundle")
    options.add_argument("evidence")
    options.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    options.add_argument("suite", choices=("timeline", "offline", "versions", "compass"))
    options.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = options.parse_args()
    verify_lab()
    assert re.fullmatch(r"history-journey-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    results = [run(version, args, evidence) for version in versions]
    raise SystemExit(any(results))
