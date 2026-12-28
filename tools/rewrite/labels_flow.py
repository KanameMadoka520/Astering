"""Rehearse label journeys in .81 and the candidate on disposable synthetic data."""

import argparse
import json
import os
from pathlib import Path
import re
import signal
import tempfile

from browser_loopback import browser_test
from drive_flow import legacy_backend
from notebook import browser_backend, terminate
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab


def version_run(args, version, evidence):
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
    with database("b") as db, tempfile.TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        backend = (legacy_backend(db, files) if version == "legacy" else
                   browser_backend(db, files, preview_root(args.bundle)))
        with backend as origin:
            output = evidence / version
            output.mkdir()
            return browser_test(
                origin, "tests/labels-flow.mjs", cwd=ROOT / "web", env=env, timeout=160,
                isolated=args.isolated,
                payload=json.dumps(dict(password=os.environ["LAB_LOGIN"], origin=origin, version=version,
                                        output=str(output), suite=args.suite, probe=args.probe)),
            )


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("suite", choices=("index", "index-wide", "keyboard", "edit", "edit-wide"))
    parser.add_argument("--probe", action="store_true", help="record candidate gaps and continue")
    parser.add_argument("--isolated", action="store_true", help="private loopback for functional checks")
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"labels-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    raise SystemExit(any([version_run(args, version, evidence) for version in versions]))
