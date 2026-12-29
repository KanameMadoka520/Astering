"""Check the exact public representations shipped by Vite on a private Rust instance."""

from hashlib import sha256
import json
import sys
from pathlib import Path
import os
import subprocess
from tempfile import TemporaryDirectory

import requests

from archive_http import cli
from distribution.encoded_assets import verify_transfers
from distribution.package import verify_site
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, verify_lab


def main():
    verify_lab()
    os.umask(0o077)
    web = preview_root(sys.argv[1])
    version = json.loads((ROOT / "web/package.json").read_text())["version"]
    verify_site(web, version)
    subprocess.run(["node", str(ROOT / "web/worker/verify-encodings.mjs"), str(web)], check=True)
    records = {
        f"site/assets/{item.name}": dict(
            size=item.stat().st_size, sha256=sha256(item.read_bytes()).hexdigest()
        )
        for item in (web / "assets").iterdir()
        if item.is_file() and item.suffix in {".js", ".css", ".gz", ".br"}
    }
    assert any(name.endswith(".br") for name in records)
    with TemporaryDirectory() as temp, database("b") as db:
        files = Path(temp, "files")
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with (
            browser_backend(
                db, files, web, MAILER_ENABLED="false", WEBHOOKS_ENABLED="false"
            ) as base,
            requests.Session() as client,
        ):
            client.trust_env = False
            verify_transfers(client, base, records)


if __name__ == "__main__":
    main()
