"""Run WebKit recovery against one disposable PostgreSQL database and Rust app."""

from hashlib import file_digest
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate


def digest(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def main():
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["RESTORE_WEBKIT_WEB"]).resolve(strict=True)
    assert web != lab and web.is_relative_to(lab)
    assert not any(path.is_symlink() for path in web.rglob("*"))
    manifest = web / ".vite" / "manifest.json"
    assert digest(manifest) == os.environ["RESTORE_WEBKIT_MANIFEST_SHA256"]
    assert digest(candidate_binary()) == os.environ["RESTORE_WEBKIT_RUST_SHA256"]
    assert digest(web / "index.html") == os.environ["RESTORE_WEBKIT_HTML_SHA256"]
    rows = json.loads(manifest.read_text())
    conversation = rows["src/conversations/Conversations.svelte"]
    imports = [rows[name]["file"] for name in conversation["imports"]]
    dependencies = [
        file for file in imports if Path(file).name.startswith(("Message-", "receipts-"))
    ]
    assert len(dependencies) == 2
    for name in [conversation["file"], *dependencies, *conversation["css"]]:
        assert name.startswith("assets/") and (web / name).is_file()
        print("asset", name, digest(web / name), flush=True)
    print("Rust", candidate_binary().parent.name, digest(candidate_binary()), flush=True)
    print("web", web.name, digest(manifest), "HTML", digest(web / "index.html"), flush=True)
    mode = os.environ.get("RESTORE_WEBKIT_MODE", "baseline")
    assert mode in ("baseline", "diagnostics", "reopen", "product", "draft")
    engine = os.environ.get("RESTORE_WEBKIT_ENGINE", "webkit")
    assert engine in ("webkit", "chromium")
    public = sorted(
        {name for row in rows.values() for name in (row["file"], *row.get("css", []))
         if name.startswith("assets/") and name.endswith((".js", ".css"))}
    )
    verify_lab()
    with TemporaryDirectory(prefix="restore-webkit-", dir=lab) as temp, database("a") as db:
        files = Path(temp) / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        user = dict(signup(), language="en")
        with candidate(
            db, files, SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
            WEBHOOKS_ENABLED="false", WEB_ROOT=str(web),
        ) as base:
            call(base + "/api", "/register", 201, data=user)
            config = dict(
                base=base, user=user, dependencies=dependencies, mode=mode, public=public,
                engine=engine, settings=rows["src/conversations/Settings.svelte"]["file"],
            )
            return browser_test(
                base, "tests/restore-webkit.mjs", cwd=ROOT / "web",
                env=browser_env(lab, engine), isolated=True,
                payload=json.dumps(config), timeout=80,
            )


if __name__ == "__main__":
    raise SystemExit(main())
