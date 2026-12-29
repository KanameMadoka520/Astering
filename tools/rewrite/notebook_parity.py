"""Compare the two notebook UIs with disposable databases and synthetic input."""

import argparse
from contextlib import contextmanager, nullcontext
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import tempfile
import time
from urllib.parse import urlsplit

import requests

from compass_flow import loopback, receipt_rollback
from drive_flow import legacy_backend
from notebook import browser_backend, terminate
from preview import preview_root
from private_fixture import private_peer
from restore import ROOT, candidate_binary, compose, created, database, dump, lab, restore, verify_lab
from traffic_http import config, sql

DOMAIN = "notebook-model.example.invalid"
BASE = "https://" + DOMAIN + ":8443/v1"
CONNECTION = "notebook-organizer"


@contextmanager
def legacy_with_model(db, root, files, host, operator=None):
    assert db in created and ip_address(host).is_private
    ca = root / "ca.crt"
    ca.chmod(0o444)
    os.chown(files, 1000, 1000)
    settings = dict(services=dict(baseline=dict(
        extra_hosts={DOMAIN: host},
        environment=dict(SSL_CERT_FILE="/notebook-ca.crt", ASTERING_OUTGOINGREQUESTS_ALLOWNONROUTABLEIPS="true"),
        volumes=[dict(type="bind", source=str(ca), target="/notebook-ca.crt", read_only=True)],
    )))
    if operator:
        settings["services"]["baseline"]["environment"]["ASTERING_SUPERADMIN_IDS"] = str(operator)
    override = root / "legacy.json"
    override.write_text(json.dumps(settings))
    container = lab["output"](
        *compose, "-f", str(override), "run", "--rm", "--pull", "never", "--no-deps", "-d",
        "-v", str(files) + ":/uploads", "-e", "ASTERING_FILES_BASEPATH=/uploads",
        "-e", "ASTERING_DATABASE_DATABASE=" + db, "baseline",
    )
    try:
        address = urlsplit(f'http://{lab["address"](container)}:3456')
        assert ip_address(address.hostname).is_private
        with loopback(address) as origin, requests.Session() as session:
            session.trust_env = False
            for _ in range(50):
                if lab["output"]("docker", "inspect", "-f", "{{.State.Running}}", container) != "true":
                    raise RuntimeError("Legacy server rejected the isolated notebook configuration")
                try:
                    if session.get(origin + "/api/v2/health", timeout=1).ok:
                        break
                except requests.RequestException:
                    pass
                time.sleep(.1)
            else:
                raise TimeoutError("Legacy notebook server did not start")
            yield origin
    finally:
        subprocess.run(["docker", "stop", "-t", "6", container], check=True, stdout=subprocess.DEVNULL)


def backend_for(version, args, db, root, files, host=None):
    operator = int(sql(db, "SELECT id FROM users WHERE username='mapper'")) if args.suite == "shared-job" else None
    if version == "legacy":
        return legacy_with_model(db, root, files, host, operator) if host else legacy_backend(db, files)
    settings = {}
    if host:
        names = ("mapper",) if operator else ("mapper", "reader")
        rows = [
            dict(user_id=int(sql(db, "SELECT id FROM users WHERE username='" + username + "'")),
                 connection_id=CONNECTION, protocol="openai-chat", base_url=BASE, address=host,
                 ca_pem=(root / "ca.crt").read_text())
            for username in names
        ]
        if operator:
            rows[0]["allow_shared"] = True
        settings["MODEL_PRIVATE_UPSTREAMS"] = json.dumps(rows)
        if operator:
            settings["SUPERADMIN_IDS"] = str(operator)
    return browser_backend(db, files, preview_root(args.bundle), **settings)


def run_version(version, args, evidence):
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory", ENGINE="chromium")
    with database("b") as db, tempfile.TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        if version == "candidate" and args.rollback_receipt:
            subprocess.run([candidate_binary(), "migrate", "up"], env=config(db, files), check=True, timeout=60)
        elif version == "candidate" and args.migrate_creation_receipts:
            sql(db, (ROOT / "server/migrations/0009_note_creations.up.sql").read_text())
        is_jobs = args.suite in ("jobs", "shared-job", "checkpoint", "apply-receipt", "apply-408", "transcript-job")
        token = secrets.token_hex(32) if is_jobs else None
        fixture = (
            private_peer(root, DOMAIN, Path(__file__).with_name("notebook").joinpath("organization_peer.py").read_text(),
                         {"token": token.encode()})
            if is_jobs else nullcontext((None, None, None))
        )
        with (fixture as (host, events, mode),
              backend_for(version, args, db, root, files, host) as origin,
              receipt_rollback(version == "candidate" and args.rollback_receipt, root) as rollback):
            output = evidence / version
            output.mkdir()
            env.update(LAB_ORIGIN=origin, NOTEBOOK_EVIDENCE=str(output))
            if rollback:
                env['RECEIPT_LEGACY_ORIGIN'] = rollback
            peer = dict(base=BASE, key=token, connection=CONNECTION, mode=str(mode)) if is_jobs else None
            result = subprocess.run(
                ["node", "tests/notebook-parity.mjs"], cwd=ROOT / "web", env=env, text=True,
                input=json.dumps(dict(password=os.environ["LAB_LOGIN"], version=version, suite=args.suite,
                                      peer=peer)), timeout=180,
            ).returncode
            if is_jobs:
                trace = events()
                (output / "provider.txt").write_text("\n".join(trace) + "\n")
                if result:
                    return result
                markers = ("tide",) if args.suite != "jobs" else ("tide", "ridge")
                if (any(line.startswith("unexpected-") for line in trace) or
                        any(sum(line.startswith(marker + " ") for line in trace) < 3 for marker in markers)):
                    print(version, "provider checkpoints:", ", ".join(trace), flush=True)
                    return 1
                if args.suite == "checkpoint":
                    completed = json.loads((output / "checkpoint.json").read_text())["completedSteps"]
                    requests = sum(line.startswith("tide ") for line in trace)
                    if requests not in (completed, completed + 1):
                        raise RuntimeError(f"{version} sent {requests} model requests for {completed} completed steps")
                if args.suite == "transcript-job":
                    ordinals = []
                    for line in trace:
                        if line.startswith("transcript-ordinals "):
                            ordinals.extend(map(int, line.split()[1].split(",")))
                    ordinals = list(dict.fromkeys(ordinals))
                    expected = list(range(1, 106))
                    if ordinals != expected:
                        raise RuntimeError(f"{version} transcript source was not exactly 105 rows in order")
                    print(version, "PASS provider saw all 105 original transcript rows in order and no later row",
                          flush=True)
                print(version, "PASS private TLS streaming checkpoints:", ", ".join(trace), flush=True)
            return result


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("suite", choices=(
        "capture", "capture-tail", "catchup", "append", "jobs", "diagnostics", "handoff", "editing", "pages",
        "shared-job", "checkpoint", "apply-receipt", "clock-zones", "transcript-job", "article-receipt",
        "create-receipt", "recording-prefs", "article-viewport", "handoff-390", "private-link", "apply-408",
    ))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--migrate-creation-receipts", action="store_true")
    parser.add_argument("--rollback-receipt", action="store_true",
                        help="route a candidate creation retry to a separate disposable .81 service")
    args = parser.parse_args()
    if args.suite == "catchup" and args.version != "candidate":
        parser.error("The catchup suite requires --version candidate")
    if args.rollback_receipt and (args.suite != "create-receipt" or args.version == "legacy"):
        parser.error("The rollback branch requires the protected candidate create-receipt suite")
    verify_lab()
    assert re.fullmatch(r"notebook-parity-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    raise SystemExit(any([run_version(version, args, evidence) for version in versions]))
