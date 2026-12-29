"""Verify remembered browser accounts against isolated .81 and Rust over HTTPS."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from audit_http import cli as migrate
from browser_accounts import proxy
from browser_env import browser_env
from browser_loopback import browser_test
from compass_flow import loopback
from identity_contract import LIMITS
from notice_flow import address
from notebook import terminate
from preview import preview_root
from restore import ROOT, compose, created, database, dump, lab, restore, verify_lab
from traffic_http import candidate


@contextmanager
def legacy_backend(db, files, home):
    assert db in created
    os.chown(files, 1000, 1000)
    container = subprocess.check_output(
        [*compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
         "-v", str(files) + ":/rehearsal",
         "-e", "ASTERING_FILES_BASEPATH=/rehearsal",
         "-e", "ASTERING_DATABASE_DATABASE=" + db,
         *[option for key, value in LIMITS.items() for option in ("-e", "ASTERING_" + key + "=" + value)],
         "-e", "ASTERING_SERVICE_PUBLICURL=" + home + "/", "baseline"],
        text=True,
    ).strip()
    try:
        backend = "http://" + lab["address"](container) + ":3456"
        lab["wait_for_service"](backend + "/api")
        with loopback(urlsplit(backend)) as relay:
            yield relay
    finally:
        subprocess.run(["docker", "stop", "-t", "10", container], check=True, stdout=subprocess.DEVNULL)


def version_run(args, version, evidence, folder):
    with TemporaryDirectory(prefix="a3-device-accounts-") as directory, database("b") as db:
        root = Path(directory)
        store = root / "files"
        store.mkdir()
        archive = root / "reference"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        if version == "candidate":
            # Browser note creation requires the idempotency ledger. Exercise
            # the shipped migration against this clone before serving it.
            migrate(db, store, "up")
        host = address()
        home = "https://" + host
        backend = (legacy_backend(db, store, home) if version == "legacy" else
                   candidate(db, store, SERVICE_PUBLICURL=home + "/", WEB_ROOT=str(preview_root(args.bundle)),
                             **LIMITS))
        with backend as upstream, proxy(root, int(host.split(":")[1]), upstream):
            output = evidence / version
            output.mkdir()
            test = "account-flow-native.mjs" if args.native else "account-flow-devices.mjs"
            return browser_test(
                home, "tests/" + test, cwd=ROOT / "web",
                env=browser_env(folder, "chromium"), isolated=args.isolated,
                payload=json.dumps(dict(home=home, output=str(output), version=version,
                                      password=os.environ["LAB_LOGIN"], width=args.width, probe=args.probe,
                                      layout=args.layout, race=args.race, channel=args.channel)),
            )


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("width", type=int, choices=(320, 390, 844, 1440))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--probe", action="store_true",
                        help="use the passive peer-tab expectation or exercise only native notifications")
    parser.add_argument("--race", action="store_true", help="hold an old profile and fail a later refresh")
    parser.add_argument("--channel", choices=("both", "storage"), default="both")
    parser.add_argument("--native", action="store_true", help="exercise the app bridge with a real web origin")
    parser.add_argument("--layout", action="store_true", help="exercise touch layouts on the Android bridge")
    parser.add_argument("--isolated", action="store_true", help="use a private Linux loopback network")
    args = parser.parse_args()
    if args.layout and (not args.native or args.race or args.probe or args.width == 1440):
        parser.error("--layout requires --native and a touch size without --probe or --race")
    if not args.layout and args.width not in (390, 1440):
        parser.error("account and inbox checks require width 390 or 1440")
    if args.race and (args.version != "candidate" or args.probe):
        parser.error("--race requires a current candidate")
    verify_lab()
    prefix = "native" if args.native else "devices"
    assert re.fullmatch(r"account-flow-" + prefix + r"-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = folder / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    raise SystemExit(any([version_run(args, version, evidence, folder) for version in versions]))
