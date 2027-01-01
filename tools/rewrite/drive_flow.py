"""Run Drive and storage flows with disposable synthetic data and a loopback browser origin."""

import argparse
from contextlib import contextmanager
from ipaddress import ip_address
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
from urllib.parse import urlsplit

from compass_flow import loopback
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, old, restore, verify_lab


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


@contextmanager
def legacy_backend(db, files):
    with old(db, files) as service:
        address = urlsplit(service)
        assert address.scheme == "http" and ip_address(address.hostname).is_private and address.port
        with loopback(address) as origin:
            yield origin


def run_version(version, args, evidence, lab):
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
               "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
               "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    if args.engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
    with database("b") as db, tempfile.TemporaryDirectory() as work:
        path = Path(work)
        archive = path / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = path / "files"
        files.mkdir()
        if version == "candidate":
            from archive_http import cli
            cli(db, files, "migrate", "up")
        service = legacy_backend(db, files) if version == "legacy" else browser_backend(db, files, preview_root(args.bundle))
        with service as origin:
            output = evidence / version
            output.mkdir()
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, ENGINE=args.engine, DRIVE_VERSION=version,
                       DRIVE_EVIDENCE=str(output), SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
                       DRIVE_SUITE=args.suite)
            if args.width:
                env["DRIVE_STORAGE_WIDTH"] = str(args.width)
            command = ["node", "tests/drive-flow.mjs"]
            if args.headed:
                env["DRIVE_HEADED"] = "1"
                command = ["xvfb-run", "--auto-servernum", *command]
            return subprocess.run(command, cwd=ROOT / "web", env=env,
                                  timeout=360).returncode


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("suite", choices=(
        "library", "cache", "taskcache", "browser", "batch", "batchfields", "batchread", "categories", "lifecycle", "storage", "storagechat", "network",
        "bulknetwork", "ownership", "ownershipretry", "uploadbatch", "uploadnav", "surfaces", "referencechain",
    ))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--width", type=int, choices=(320, 390, 1440), help="storage cleanup viewport")
    parser.add_argument("--headed", action="store_true", help="use a real Xvfb window for browser focus evidence")
    args = parser.parse_args()
    if args.suite == "library" and args.version != "candidate":
        parser.error("library requires --version candidate")
    if args.suite == "ownershipretry" and args.version != "candidate":
        parser.error("ownershipretry requires --version candidate")
    if args.width and args.suite != "storage":
        parser.error("--width is only available for the storage suite")
    if args.suite == "bulknetwork" and args.engine != "chromium":
        parser.error("The bulknetwork suite uses Chromium network emulation")
    verify_lab()
    assert re.fullmatch(r"drive-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab_dir / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    codes = [run_version(version, args, evidence, lab_dir) for version in versions]
    raise SystemExit(any(codes))
