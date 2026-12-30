"""Measure the four assistant entry points on one private frozen application."""

import argparse
from datetime import datetime, timezone
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate


BACKEND_SHA = "01410da3a2cb118fcd0e6710c2838157a84daba414c1825b4f392f07e693ddae"
MANIFEST_SHA = "b4393b5d5daff607b2f031bd04bc2e8538bae73f6444b4221748e7da3513b0f5"
NOTE = "导航验收 · 望远镜校准"
CHAT = "导航验收 · 月面观测"


def sha256(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def record(evidence, label):
    line = f"{datetime.now(timezone.utc).isoformat()} {label}"
    with (evidence / "phases.log").open("a") as log:
        print(line, file=log)
    print(line, flush=True)


def prepare(api):
    person = signup()
    credentials = {field: person[field] for field in ("username", "password")}
    call(api, "/register", 201, data=person)
    token = call(api, "/login", data=credentials)["token"]
    call(api, "/notes", 201, token=token, data=dict(title=NOTE, content="镜片清洁和校准记录。"))
    call(api, "/ai/conversations", 201, token=token, data=dict(title=CHAT))
    return credentials, token


def verify_no_runs(files, api, token):
    listing = call(api, "/ai/automations", token=token)
    assert listing["total"] == 0 and not listing["items"]
    ledgers = sum(1 for _ in files.rglob(".automations.enc"))
    assert ledgers == 0
    return dict(plans=0, ledgers=ledgers)


def journey(lab, web, evidence, rounds, maps, trace_hops, throttle_width):
    settings = dict(
        WEB_ROOT=str(web),
        SERVICE_ENABLEREGISTRATION="true",
        MAILER_ENABLED="false",
        WEBHOOKS_ENABLED="false",
        JOBS_AUTH_MAINTENANCE="0",
        JOBS_AUTOMATIONS="0",
        JOBS_MAIL="0",
        JOBS_NOTIFICATION_MAIL="0",
        JOBS_REMINDERS="0",
        JOBS_BARK="0",
    )
    with TemporaryDirectory(prefix="a3-assistant-nav-") as temp, database("c") as db:
        files = Path(temp, "files")
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with candidate(db, files, **settings, **same_origin()) as origin:
            api = origin + "/api"
            credentials, token = prepare(api)
            before = verify_no_runs(files, api, token)
            record(evidence, "browser-start")
            status = browser_test(
                origin,
                "tests/assistant-navigation-perf.mjs",
                cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                isolated=True,
                timeout=300,
                payload=json.dumps(
                    dict(
                        origin=origin,
                        maps=maps,
                        credentials=credentials,
                        evidence=str(evidence),
                        note=NOTE,
                        chat=CHAT,
                        rounds=rounds,
                        traceHops=trace_hops,
                        throttleWidth=throttle_width,
                    )
                ),
            )
            after = verify_no_runs(files, api, token)
            record(evidence, f"browser-exit-{status}")
            (evidence / "read-only.json").write_text(
                json.dumps(dict(before=before, after=after, network="private loopback"), indent=2)
                + "\n"
            )
            return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument(
        "--smoke", action="store_true", help="only two measured cycles per viewport"
    )
    parser.add_argument("--bundle", default="pw298m")
    parser.add_argument("--app-sha256")
    parser.add_argument("--manifest-sha256")
    parser.add_argument(
        "--throttle-width",
        type=int,
        choices=(390, 1366),
        default=390,
        help="apply 4x Chromium CPU slowdown only at this width, without changing touch or layout",
    )
    parser.add_argument(
        "--trace-hops", action="store_true", help="trace each ordered pair of warm routes without querying layout"
    )
    parser.add_argument(
        "--profile", action="store_true", help="use private source maps for attribution only"
    )
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    assert re.fullmatch(r"assistive-perf-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    binary = candidate_binary().resolve(strict=True)
    web = preview_root(args.bundle)
    app_hash = sha256(binary)
    web_hash = sha256(web / ".vite/manifest.json")
    assert re.fullmatch(r"opt[0-9]+", binary.parent.name)
    if args.bundle == "pw298m":
        assert app_hash == BACKEND_SHA and web_hash == MANIFEST_SHA
    else:
        assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
        assert app_hash == args.app_sha256 and web_hash == args.manifest_sha256
    maps = None
    if args.profile:
        private = lab / f"{web.name}-maps"
        assert private.is_dir() and private.resolve(strict=True) == private
        assert not any(web.rglob("*.map"))
        maps = str(private)
    evidence = lab / args.evidence
    evidence.mkdir()
    build = dict(
        profile=binary.parent.name,
        bundle=web.name,
        backend_sha256=app_hash,
        manifest_sha256=web_hash,
        smoke=args.smoke,
        profile_maps=args.profile,
    )
    if args.trace_hops:
        build["trace_hops"] = True
    if args.throttle_width != 390:
        # Keep the original receipt format for the standard mobile slowdown.
        build["throttle_width"] = args.throttle_width
    (evidence / "build.json").write_text(json.dumps(build, indent=2) + "\n")
    status = 1
    try:
        record(evidence, "fixture-start")
        status = journey(
            lab, web, evidence, 2 if args.smoke else 20, maps, args.trace_hops, args.throttle_width
        )
        record(evidence, "fixture-cleanup-complete")
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
        record(evidence, f"finished-{status}")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
