"""Witness public-page editing and anonymous reads on disposable .81 and 3.0 services."""

import argparse
from pathlib import Path
import os
import re
import signal
import subprocess
from tempfile import TemporaryDirectory

from account_flow import browser_origin, terminate
from access_flow import candidate_with_flags
from identity_contract import LIMITS
from restore import ROOT, database, dump, old, restore, verify_lab


def run(version, args, evidence):
    allowed = (
        "PATH",
        "HOME",
        "TMPDIR",
        "LANG",
        "PLAYWRIGHT_BROWSERS_PATH",
        "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS",
        "XDG_RUNTIME_DIR",
        "GIO_EXTRA_MODULES",
        "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS",
        "LIBGL_DRIVERS_PATH",
        "LIBGL_ALWAYS_SOFTWARE",
        "EGL_PLATFORM",
    )
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
    if args.engine == "webkit" and (launcher := evidence.parent / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(launcher)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "seed"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        out = evidence / version
        out.mkdir()
        env.update(
            LAB_DATABASE=db,
            ENGINE=args.engine,
            SHOWCASE_VERSION=version,
            SHOWCASE_OUTPUT=str(out),
            SHOWCASE_SUITE=args.suite,
            SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
        )

        def browser(origin):
            return subprocess.run(
                ["node", "tests/showcase-flow.mjs"],
                env={**env, "LAB_ORIGIN": origin},
                cwd=ROOT / "web",
                timeout=300,
            ).returncode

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
    options.add_argument("suite", choices=("editor", "privacy"))
    options.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = options.parse_args()
    verify_lab()
    assert re.fullmatch(r"showcase-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    results = [run(version, args, evidence) for version in versions]
    raise SystemExit(any(results))
