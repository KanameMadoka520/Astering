"""Verify the frozen public dependency and WebView recovery in a disposable Rust site."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from restore import candidate_binary, database, verify_lab
from traffic_http import candidate


def manifest(path):
    assert not any(item.is_symlink() for item in path.rglob("*"))
    return json.loads((path / ".vite/manifest.json").read_bytes())


def receipt_dependency(entries):
    pending = list(entries["src/conversations/Conversations.svelte"]["imports"])
    seen = set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        pending.extend(entries[key].get("imports", ()))
    asset, = [entries[key]["file"] for key in seen
              if Path(entries[key]["file"]).name.startswith("receipts-")]
    return asset


def main(args):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    binary = candidate_binary()
    assert binary.parent.name == "opt324"
    assert sha256(binary.read_bytes()).hexdigest() == "7a9eb4b76b694ad66adf002bf25b0774e3baf69c89a0e422a8447592a08f04e9"
    if args.plain_loopback and args.scenario == "native-draft":
        raise ValueError("The Android bridge requires a trusted top-level HTTPS origin")
    original = args.original.resolve(strict=True)
    web = args.bundle.resolve(strict=True)
    assert all(path != lab and path.is_relative_to(lab) for path in (original, web))
    dependency = receipt_dependency(manifest(original))
    files = manifest(web)
    if args.expected == "candidate":
        assert not (web / dependency).exists()
        assert not any(Path(entry["file"]).name.startswith("receipts-") for entry in files.values())
        shell = files["index.html"]
        assert not shell.get("imports"), "moving the parser must not add another initial JS request"
    roots = dict(dependency=dependency, note=files["src/notes/Notes.svelte"]["file"],
                 models=files["src/conversations/Settings.svelte"]["file"])
    env = browser_env(lab, args.engine)
    with TemporaryDirectory(prefix="view-dependency-lab-", dir=lab) as temp, database("a") as db:
        work = Path(temp)
        store = work / "files"
        store.mkdir()
        tls = None
        if not args.plain_loopback:
            certificate = work / "loopback.crt"
            key = work / "loopback.key"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                            "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                            "-keyout", str(key), "-out", str(certificate)],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            tls = dict(cert=str(certificate), key=str(key))
        cli(db, store, "migrate", "init")
        cli(db, store, "migrate", "up")
        user = dict(signup(), language=args.language)
        with candidate(db, store, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true",
                       MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
                       JOBS_AUTOMATIONS="0", JOBS_MAIL="0") as origin:
            call(origin + "/api", "/register", 201, data=user)
            proof = dict(expected=args.expected, engine=args.engine, scenario=args.scenario,
                         binary=binary.parent.name, bundle=web.name, roots=roots, https=tls is not None, language=args.language,
                         android_browser=args.android_browser,
                         manifest=sha256((web / ".vite/manifest.json").read_bytes()).hexdigest())
            print(json.dumps(proof), flush=True)
            data = dict(proof, upstream=origin, user=user, tls=tls)
            if args.scenario in ("local-recovery", "additional-recovery"):
                signed_in = call(origin + "/api", "/login", data={
                    "username": user["username"], "password": user["password"],
                })
                project = call(origin + "/api", "/projects", 201, token=signed_in["token"],
                               data={"title": "Recovery test project"})
                board, = [view["id"] for view in project["views"] if view["view_kind"] == "kanban"]
                data["project"] = dict(id=project["id"], board=board)
                if args.scenario == "additional-recovery":
                    task = call(origin + "/api", f"/projects/{project['id']}/tasks", 201,
                                token=signed_in["token"], data={"title": "Original recovery task"})
                    data["task"] = task["id"]
                    slug = "recovery-test-publication"
                    call(origin + "/api", "/showcase/publish", token=signed_in["token"], data={
                        "slug": slug, "days": 7, "end_hour": 21, "format": "markdown", "title": "Published fixture",
                    })
                    data["public_path"] = f"/p/{slug}"
            return browser_test(origin, "tests/view-dependency-recovery.mjs",
                                cwd=Path(__file__).resolve().parents[2] / "web", env=env,
                                isolated=True, timeout=100, payload=json.dumps(data))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--original", required=True, type=Path)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--expected", choices=("baseline", "candidate"), required=True)
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--scenario", choices=("receipts", "native-draft", "web-draft", "local-recovery", "additional-recovery"), required=True)
    parser.add_argument("--language", choices=("en", "zh-CN"), default="en")
    parser.add_argument("--android-browser", choices=("webview", "chrome"))
    parser.add_argument("--plain-loopback", action="store_true", help="Exercise WPE without a TLS backend")
    raise SystemExit(main(parser.parse_args()))
