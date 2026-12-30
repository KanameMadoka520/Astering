"""Compare Compass in the .81 and candidate UIs using separate synthetic databases."""

import argparse
from contextlib import contextmanager, nullcontext
from ipaddress import ip_address
import os
from pathlib import Path
import re
from select import select
import signal
from socket import create_connection
from socketserver import BaseRequestHandler, ThreadingTCPServer
import subprocess
import tempfile
from threading import Thread
from urllib.parse import urlsplit

from browser_loopback import browser_test
from preview import preview_root
from restore import ROOT, candidate_binary, database, dump, old, restore, verify_lab
from traffic_http import candidate, config


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


@contextmanager
def loopback(address):
    # Forward .81 HTTP bytes unchanged. The loopback origin also gives its browser
    # code the secure-context APIs used on its HTTPS origin.
    class Relay(BaseRequestHandler):
        def handle(self):
            try:
                with create_connection((address.hostname, address.port), timeout=10) as upstream:
                    sides = {self.request: upstream, upstream: self.request}
                    while ready := select(sides, [], [], 40)[0]:
                        for source in ready:
                            data = source.recv(65536)
                            if not data:
                                return
                            sides[source].sendall(data)
            except OSError:
                return

    class Server(ThreadingTCPServer):
        daemon_threads = True

    with Server(("127.0.0.1", 0), Relay) as server:
        runner = Thread(target=server.serve_forever, daemon=True)
        runner.start()
        try:
            yield f"http://127.0.0.1:{server.server_address[1]}"
        finally:
            server.shutdown()
            runner.join()


@contextmanager
def receipt_rollback(enabled, root):
    if not enabled:
        yield None
        return
    files = root / "rollback-files"
    files.mkdir()
    with database("a") as db, old(db, files) as service:
        address = urlsplit(service)
        assert address.scheme == "http" and ip_address(address.hostname).is_private and address.port
        with loopback(address) as origin:
            yield origin


def flow(version, args, evidence, lab):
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
            # The deployed candidate uses its own schema additions. The .81 copy stays at its original revision.
            subprocess.run([candidate_binary(), "migrate", "up"], env=config(db, files),
                           check=True, timeout=60)
        backend = (old(db, files) if version == "legacy" else
                   candidate(db, files, WEB_ROOT=str(preview_root(args.bundle))))
        with backend as service:
            address = urlsplit(service)
            host = ip_address(address.hostname)
            assert address.scheme == "http" and host.is_private and address.port
            assert version == "legacy" or host.is_loopback
            output = evidence / version
            output.mkdir()
            access = loopback(address) if version == "legacy" else nullcontext(f"http://{address.netloc}")
            with access as origin, receipt_rollback(version == "candidate" and args.rollback_receipt, path) as rollback:
                env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, ENGINE=args.engine, COMPASS_VERSION=version,
                           COMPASS_EVIDENCE=str(output), SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
                           COMPASS_SUITE=args.suite, COMPASS_OBSERVE_DUPLICATES=str(int(args.observe_duplicates)),
                           COMPASS_HISTORY_TRACE=str(int(args.trace_history)),
                           COMPASS_HISTORY_TRANSITION=args.history_transition)
                if rollback:
                    env["RECEIPT_LEGACY_ORIGIN"] = rollback
                # The second account opens the editor with its own cold module graph.
                # Lab container lifecycle events must not change its network mid-import.
                if version == "candidate" and args.suite in {"writer-image-replacement", "writer-image-recovery"}:
                    return browser_test(origin, "tests/compass-flow.mjs", cwd=ROOT / "web", env=env,
                                        isolated=True, timeout=300)
                return subprocess.run(["node", "tests/compass-flow.mjs"], cwd=ROOT / "web", env=env,
                                      timeout=300).returncode


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("suite", choices=("contrast", "editing", "first-draft", "media", "permissions", "library",
                                          "reader", "drafts", "recovery", "settings", "identity", "writer-limits",
                                          "space-switch", "markdown-export", "export-access", "team-settings", "version-conflict",
                                          "settings-conflict", "library-recovery", "orphan-draft", "history-revocation",
                                          "reader-continuity", "history-navigation", "library-navigation",
                                          "team-contribution", "writer-touch", "writer-details", "writer-scope",
                                          "writer-image-replacement", "writer-image-recovery",
                                          "writer-focus", "writer-receipt", "settings-guard",
                                          "history-pages", "library-restore", "library-paths", "library-paths-access",
                                          "active-writer-access", "active-reader-access", "locked-space-scope",
                                          "writer-tags", "reader-links", "reader-delete-race",
                                          "core-chain", "visual-root", "library-tails", "create-receipt",
                                          "create-media-receipt"))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--observe-duplicates", action="store_true")
    parser.add_argument("--rollback-receipt", action="store_true",
                        help="route a candidate creation retry to a separate disposable .81 service")
    parser.add_argument("--trace-history", action="store_true")
    parser.add_argument("--history-transition", choices=("rapid", "same-document", "cold-list", "desktop"),
                        default="rapid")
    args = parser.parse_args()
    if args.suite != "history-navigation" and (args.trace_history or args.history_transition != "rapid"):
        parser.error("The history trace and transition require the history-navigation suite")
    if args.suite == "identity" and args.version != "candidate":
        parser.error("The identity suite requires --version candidate")
    if args.suite == "create-media-receipt" and args.version != "candidate":
        parser.error("The create-media-receipt suite requires --version candidate")
    if args.suite in {"writer-image-replacement", "writer-image-recovery"} and args.version != "candidate":
        parser.error(f"The {args.suite} suite requires --version candidate")
    if args.rollback_receipt and (args.suite != "create-receipt" or args.version == "legacy" or args.observe_duplicates):
        parser.error("The rollback branch requires the protected candidate create-receipt suite")
    if args.suite in {"writer-tags", "reader-links", "visual-root"} and args.engine != "chromium":
        parser.error(f"The {args.suite} suite requires Chromium's browser controls")
    verify_lab()
    assert re.fullmatch(r"compass-flow-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab_dir / args.evidence
    evidence.mkdir()
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    codes = [flow(version, args, evidence, lab_dir) for version in versions]
    raise SystemExit(any(codes))
