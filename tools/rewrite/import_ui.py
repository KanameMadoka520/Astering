"""Verify migration links, live availability and return-code handling with isolated applications."""

import argparse
from collections import Counter
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from browser_apps import browser_env
from compass_flow import loopback
from drive_flow import legacy_backend, terminate
from import_contract import providers
from notebook import browser_backend
from preview import preview_root
from provider_contract import JPG, graph, host, serve, settings
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate, sql


class BrowserChallenges:
    """Only the authorization challenge can leave the browser. No bearer credentials."""

    def __init__(self, path):
        self.path = path

    def __getitem__(self, source):
        assert source in ("todoist", "microsoft-todo")
        value = (self.path / source).read_text()
        assert re.fullmatch(r"[a-zA-Z0-9_-]{43}", value)
        return value


def visit(base, env, evidence, variant, db, work):
    out = evidence / variant
    out.mkdir()
    scoped = dict(
        env,
        LAB_ORIGIN=base,
        LAB_DATABASE=db,
        APP_EVIDENCE=str(out),
        APP_VERSION=variant,
        IMPORT_CHALLENGES=str(work),
        SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
    )
    subprocess.run(
        ["node", "tests/import-availability.mjs"],
        cwd=ROOT / "web",
        env=scoped,
        check=True,
        timeout=140,
    )


def run(mode, web, env, evidence):
    with database("a" if mode == "roundtrip" else "b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "seed", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        english = env["ENGINE"] == "firefox"
        lang = "en" if english else "zh-CN"
        sql(db, "UPDATE users SET language='" + lang + "' WHERE username='mapper'")

        def check(base):
            visit(base, env, evidence, mode, db, root)

        if mode == "legacy-off":
            with legacy_backend(db, files) as base:
                check(base)
        elif mode == "legacy-on":
            with providers(db, files) as base, loopback(urlsplit(base)) as origin:
                check(origin)
        elif mode == "rust-off":
            with browser_backend(db, files, web) as base:
                check(base)
        elif mode == "rust-on":
            with candidate(db, files, WEB_ROOT=str(web), **settings()) as base:
                check(base)
        elif mode == "roundtrip":
            with serve(JPG.read_bytes()) as (peer, port), host(db, files, port, web) as base:
                peer.challenge = BrowserChallenges(root)
                check(base)
                rows = graph(db)
                counts = Counter(domain for _, domain, _ in peer.events)
                assert len(peer.events) == 14 and counts["api.trello.com"] == 6
            with candidate(db, files) as base:
                assert graph(db) == rows
                print(
                    "PASS 3 private projects, 4 distinct tasks and completion states survive a fresh CLI",
                    flush=True,
                )
        else:
            raise ValueError(mode)


def main():
    variants = ("legacy-off", "rust-off", "legacy-on", "rust-on", "roundtrip")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("out")
    parser.add_argument("engine", choices=("chromium", "webkit", "firefox"))
    parser.add_argument("--modes", nargs="+", choices=variants, default=variants)
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"import-ui-[a-z0-9-]{1,48}", args.out)
    folder = lab / args.out
    folder.mkdir()
    for mode in args.modes:
        run(mode, preview_root(args.bundle), browser_env(lab, args.engine), folder)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    main()
