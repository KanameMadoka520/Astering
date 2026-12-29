"""Verify Drive upload outcomes across the same disposable .81 and Rust services."""

import argparse
from contextlib import closing
import os
from pathlib import Path
import socket
import subprocess
from tempfile import TemporaryDirectory

from bridge_assets import build, old_endpoint, verify
from browser_cutover import HOME, cycle, serve
from browser_env import browser_env
from restore import ROOT, database, dump, new, old, restore, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--baseline", action="store_true", help="document the pre-fix comparison")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    evidence = args.evidence.resolve()
    assert web.is_relative_to(lab) and evidence.is_relative_to(lab)
    assert (web / ".vite/manifest.json").is_file()
    with closing(socket.socket()) as port:
        assert port.connect_ex(("127.0.0.1", 13456)) != 0, "isolated edge is busy"
    evidence.mkdir()
    env = browser_env(lab, "chromium")
    env.update(LAB_ORIGIN=HOME, LAB_LOGIN=os.environ["LAB_LOGIN"], DRIVE_EVIDENCE=str(evidence),
               DRIVE_CUTOVER_MODE="baseline" if args.baseline else "candidate")
    with TemporaryDirectory(dir=lab) as temp, database("a") as db:
        work = Path(temp)
        store = work / "files"
        store.mkdir()
        archive = work / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        assets = build(work, web, old_endpoint())
        assert verify(work) == set(assets)
        with closing(socket.socket()) as port:
            port.bind(("127.0.0.1", 0))
            origin_port = port.getsockname()[1]
        assert origin_port != 13456
        client = subprocess.Popen(
            ["node", "tests/cutover-drive.mjs"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            cwd=ROOT / "web", env=env,
        )
        try:
            with serve(work, f"http://127.0.0.1:{origin_port}/api"):
                with old(db, store) as upstream, serve(work, upstream, origin_port):
                    cycle(client, "open-81")
                cycle(client, "maintenance-1")
                with new(db, store, web_root=web) as upstream, serve(work, upstream, origin_port):
                    cycle(client, "move-3")
                cycle(client, "maintenance-2")
                with old(db, store) as upstream, serve(work, upstream, origin_port):
                    cycle(client, "back-81")
                if not args.baseline:
                    cycle(client, "maintenance-3")
                    with old(db, store) as upstream, serve(work, upstream, origin_port):
                        cycle(client, "resume-81")
                    with new(db, store, web_root=web) as upstream, serve(work, upstream, origin_port):
                        cycle(client, "permission-3")
            assert client.wait(timeout=15) == 0
        finally:
            if client.poll() is None:
                client.terminate()
                try:
                    client.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    client.kill()
                    client.wait(timeout=5)


if __name__ == "__main__":
    main()
