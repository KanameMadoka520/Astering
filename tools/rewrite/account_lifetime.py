"""Measure same-document account switches over the normal HTTPS application."""

import argparse
from datetime import datetime, timezone
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory

from account_flow import terminate
from audit_http import cli as migrate
from browser_accounts import proxy
from browser_env import browser_env
from browser_loopback import browser_test
from notice_flow import address
from preview import preview_root
from restore import ROOT, candidate_binary, database, dump, restore, verify_lab
from traffic_http import candidate


def stamp():
    return datetime.now(timezone.utc).isoformat()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--switches", type=int, choices=(4, 12, 100), default=100)
    parser.add_argument("--width", type=int, choices=(1024, 1366), default=1366)
    parser.add_argument(
        "--heap-groups",
        action="store_true",
        help="additional GC and aggregate V8 histograms on a separate long run",
    )
    parser.add_argument(
        "--diagnostic",
        action="store_true",
        help="run a route-only control, count session objects and test private Chromium reclamation",
    )
    args = parser.parse_args()
    if args.heap_groups and args.switches != 100:
        parser.error("--heap-groups requires a new 100-switch run")
    if args.diagnostic != (args.switches == 12):
        parser.error("--diagnostic and --switches 12 are required together")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = preview_root(args.bundle)
    binary = candidate_binary()
    assert binary.parent.name.startswith("opt")
    assert re.fullmatch(r"account-lifetime-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    available = next(
        int(row.split()[1])
        for row in Path("/proc/meminfo").read_text().splitlines()
        if row.startswith("MemAvailable:")
    )
    assert available >= 5 * 1024 * 1024, "Need at least 5 GiB available memory before sampling"
    evidence = lab / args.evidence
    evidence.mkdir()
    viewport = dict(width=args.width, height=768 if args.width == 1024 else 900)
    artifacts = dict(
        profile=binary.parent.name,
        web=args.bundle,
        switches=args.switches,
        diagnostic=args.diagnostic,
        viewport=viewport,
        heap_groups=args.heap_groups,
        started=stamp(),
        available_mib_at_start=available // 1024,
    )
    for name, path in (
        ("backend_sha256", binary),
        ("manifest_sha256", bundle / ".vite/manifest.json"),
    ):
        with path.open("rb") as source:
            artifacts[name] = file_digest(source, "sha256").hexdigest()
    (evidence / "artifacts.json").write_text(json.dumps(artifacts, indent=2) + "\n")

    def phase(name):
        message = f"{stamp()} {name}"
        with (evidence / "phases.log").open("a") as log:
            print(message, file=log)
        print(message, flush=True)

    status = 1
    try:
        phase("fixture-start")
        with TemporaryDirectory(prefix="a3-account-lifetime-") as directory, database("b") as db:
            root = Path(directory)
            archive = root / "reference"
            store = root / "files"
            store.mkdir()
            restore(db, archive, dump("reference", archive))
            archive.unlink()
            migrate(db, store, "up")
            host = address()
            home = "https://" + host
            with candidate(
                db, store, SERVICE_PUBLICURL=home + "/", WEB_ROOT=str(bundle)
            ) as upstream:
                with proxy(root, int(host.split(":")[1]), upstream):
                    phase("browser-start")
                    browser_status = browser_test(
                        home,
                        "tests/account-lifetime.mjs",
                        cwd=ROOT / "web",
                        env=browser_env(lab, "chromium"),
                        isolated=True,
                        timeout=2200,
                        payload=json.dumps(
                            dict(
                                home=home,
                                evidence=str(evidence),
                                diagnostic=args.diagnostic,
                                viewport=viewport,
                                password=os.environ["LAB_LOGIN"],
                                switches=args.switches,
                                heapGroups=args.heap_groups,
                            )
                        ),
                    )
                    phase(f"browser-exit-{browser_status}")
        phase("fixture-cleanup-complete")
        status = browser_status
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
        phase(f"finished-{status}")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
