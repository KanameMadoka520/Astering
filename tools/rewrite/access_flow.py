"""Compare browser account entry points on two disposable private databases."""

import argparse
from contextlib import contextmanager, nullcontext
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile

from account_flow import browser_origin, candidate, mailbox, previous, terminate
from identity_contract import LIMITS
from notebook import candidate_binary
from preview import preview_root
from restore import ROOT, compose, created, database, dump, lab, out, restore, verify_lab
from traffic_http import config


@contextmanager
def previous_with_flags(db, flags):
    assert db in created
    options = [item for key, value in flags.items() for item in ("-e", f"ASTERING_{key}={value}")]
    container = out(*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
                    "--label", "astering.access-flow=" + db, "-e", "ASTERING_DATABASE_DATABASE=" + db,
                    *options, "baseline")
    try:
        address = f'http://{lab["address"](container)}:3456/api'
        lab["wait_for_service"](address)
        with browser_origin(address) as origin:
            yield origin, None
    finally:
        subprocess.run(["docker", "stop", "-t", "5", container], check=True, stdout=subprocess.DEVNULL)


@contextmanager
def candidate_with_flags(db, files, bundle, flags):
    env = config(db, files, WEB_ROOT=str(preview_root(bundle)), **flags)
    origin = "http://" + env["ASTERING_SERVICE_INTERFACE"]
    env["ASTERING_SERVICE_PUBLICURL"] = origin + "/"
    with subprocess.Popen([candidate_binary()], env=env, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as service:
        try:
            lab["wait_for_service"](origin + "/api")
            assert service.poll() is None
            yield origin, None
        finally:
            service.terminate()
            service.wait(timeout=12)


def run_version(version, args, evidence):
    keys = (
        "PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
        "XDG_RUNTIME_DIR", "XDG_DATA_DIRS", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM",
    )
    env = {key: os.environ[key] for key in keys if key in os.environ}
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
    launcher = evidence.parent / "wk-browser"
    if args.engine == "webkit" and launcher.is_file():
        env["BROWSER_PATH"] = str(launcher)
    uses_mail = args.suite == "registration"
    with database("b") as db, tempfile.TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        if args.suite == "sessions":
            # Expire a real bearer on the server while leaving the browser's clock untouched.
            flags = dict(SERVICE_JWTTTLSHORT="14", **LIMITS)
            service = previous_with_flags(db, flags) if version == "legacy" else candidate_with_flags(db, files, args.bundle, flags)
        elif args.suite == "public-signup":
            flags = dict(SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false", **LIMITS)
            service = previous_with_flags(db, flags) if version == "legacy" else candidate_with_flags(db, files, args.bundle, flags)
        elif args.suite == "login" and version == "legacy":
            service = previous_with_flags(db, LIMITS)
        elif version == "legacy":
            service = previous(db, files, uses_mail)
        else:
            service = candidate(db, files, preview_root(args.bundle), uses_mail)
        with service as (origin, smtp), (mailbox(smtp) if smtp else nullcontext("")) as inbox:
            output = evidence / version
            output.mkdir()
            env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, ENGINE=args.engine, ACCESS_VERSION=version,
                       ACCESS_EVIDENCE=str(output), SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
                       ACCESS_SUITE=args.suite, ACCESS_TEST_MAILBOX=inbox)
            return subprocess.run(["node", "tests/access-flow.mjs"], cwd=ROOT / "web", env=env,
                                  timeout=420).returncode


def main():
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument(
        "suite", choices=("login", "mobile-login", "registration", "public-signup", "authorize", "sessions", "tokens", "logout"),
    )
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"access-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    statuses = [run_version(version, args, evidence) for version in versions]
    return int(any(statuses))


if __name__ == "__main__":
    raise SystemExit(main())
