"""Exercise read-only usage with actual granted and ungranted isolated services."""

import argparse
from contextlib import ExitStack
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory

from account_flow import terminate
from access_flow import candidate_with_flags, previous_with_flags
from identity_contract import LIMITS
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql


def exercise(version, bundle, evidence):
    keys = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
            "XDG_RUNTIME_DIR", "XDG_DATA_DIRS", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
            "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    env = {key: os.environ[key] for key in keys if key in os.environ}
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
    with database("b") as db, TemporaryDirectory() as work, ExitStack() as stack:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        owner = sql(db, "SELECT id FROM users WHERE username='reader'")
        assert owner.isdigit() and int(owner) > 0

        def start(flags):
            if version == "legacy":
                return stack.enter_context(previous_with_flags(db, flags))[0]
            files = root / ("granted" if "USAGE_ADMIN_IDS" in flags else "ungranted")
            files.mkdir()
            return stack.enter_context(candidate_with_flags(db, files, bundle, flags))[0]

        granted = start(dict(USAGE_ADMIN_IDS=owner, **LIMITS))
        ungranted = start(LIMITS)
        output = evidence / version
        output.mkdir()
        env.update(USAGE_ORIGIN=granted, USAGE_LIMITED=ungranted, USAGE_EVIDENCE=str(output),
                   USAGE_VERSION=version, SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"])
        return subprocess.run(["node", "tests/account-flow-usage.mjs"], cwd=ROOT / "web",
                              env=env, timeout=220).returncode


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"account-flow-usage-[a-z0-9-]+", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    statuses = [exercise(version, args.bundle, evidence) for version in versions]
    raise SystemExit(any(statuses))
