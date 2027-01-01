"""Two real applications on disposable .81 databases, with only synthetic browser users."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory
import zipfile

from browser_env import browser_env
from browser_loopback import browser_test
from drive_flow import legacy_backend, terminate
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql

FLOWS = {
    "shell": "shell-essentials.mjs",
    "shell-resize": "shell-essentials.mjs",
    "home-install": "install-flows.mjs",
    "task-resume": "resume-task.mjs",
    "brand": "appearance-pages.mjs",
    "night": "appearance-pages.mjs",
    "paper": "appearance-pages.mjs",
    "tour": "appearance-pages.mjs",
    "tour390": "appearance-pages.mjs",
    "tour320": "appearance-pages.mjs",
    "accountMenu": "appearance-pages.mjs",
    "daylight": "appearance-pages.mjs",
    "dayBoard": "appearance-pages.mjs",
    "dayBoard390": "appearance-pages.mjs",
    "workspace-controls": "appearance-pages.mjs",
    "workspace-agenda": "appearance-pages.mjs",
    "workspace-recent": "appearance-pages.mjs",
    "workspace-recent390": "appearance-pages.mjs",
    "workspace-title": "appearance-pages.mjs",
    "spoken": "appearance-pages.mjs",
    "spoken-examples": "appearance-pages.mjs",
    "spoken-shortcuts": "appearance-pages.mjs",
    "spoken-aliases": "appearance-pages.mjs",
    "spoken-opening": "appearance-pages.mjs",
    "spoken-draft": "appearance-pages.mjs",
    "spoken-preferences": "appearance-pages.mjs",
    "spoken-notes": "appearance-pages.mjs",
    "spoken-recordings": "appearance-pages.mjs",
    "largeType": "appearance-pages.mjs",
    "driveAccess": "appearance-pages.mjs",
    "driveWait": "appearance-pages.mjs",
    "navigation": "weak-navigation.mjs",
    "draft-reload": "weak-navigation.mjs",
    "start-reload": "weak-navigation.mjs",
    "active-navigation": "weak-navigation.mjs",
    "page-timing": "weak-navigation.mjs",
    "feedback": "completion-feedback.mjs",
    "guide": "guided-journey.mjs",
    "task-detail-views": "task-detail-view-shortcuts.mjs",
    "missing": "unknown-route.mjs",
    "export": "account-export.mjs",
    "directory": "integration-directory.mjs",
}


def verify_export(path):
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        assert archive.read("VERSION")
        for name in archive.namelist():
            assert b"private-foreign-sentinel" not in archive.read(name)
        projects = json.loads(archive.read("data.json"))
        match = [row for row in projects if row["title"] == "Export browser owner"]
        assert len(match) == 1
        assert [row["title"] for row in match[0]["tasks"]] == ["Sample item"]
        notes = [
            json.loads(archive.read(name))
            for name in archive.namelist()
            if name.endswith("/note.json")
        ]
        assert any(note["title"] == "Sample article" for note in notes)
    print(
        "PASS ZIP integrity, exact project and task, note and foreign-account isolation", flush=True
    )


@contextmanager
def speech_site(version, db, files, web):
    from ipaddress import ip_address
    from urllib.parse import urlsplit

    from drive_flow import loopback
    from voice_corpus import legacy, worker

    with worker(files.parent / "run") as sock:
        if version == "legacy":
            with legacy(db, files, sock) as base:
                address = urlsplit(base)
                assert address.scheme == "http" and ip_address(address.hostname).is_private and address.port
                with loopback(address) as origin:
                    yield origin
        else:
            with browser_backend(db, files, web, NAVIGATION_SOCKET=str(sock)) as base:
                yield base


@contextmanager
def app_copy(version: str, web: Path, speech=False, *, project_access=False):
    with database("b") as db, TemporaryDirectory() as work:
        path = Path(work)
        archive = path / "seed"
        files = path / "files"
        files.mkdir()
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        sql(db, "UPDATE users SET language='en' WHERE username='reader'")
        sql(db, "UPDATE users SET language='zh-CN' WHERE username='mapper'")
        if project_access:
            from project_access import upgrade

            assert version == "candidate"
            upgrade(db, files)
        service = speech_site(version, db, files, web) if speech else (
            legacy_backend(db, files) if version == "legacy" else browser_backend(db, files, web)
        )
        with service as base:
            yield base, db


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flow", choices=FLOWS)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("--version", choices=("legacy", "candidate", "both"), default="both")
    parser.add_argument("--isolated", action="store_true", help="use a private Linux loopback network")
    parser.add_argument("--profile", action="store_true", help="use the matching private Vite maps for page-timing")
    parser.add_argument(
        "--alias-width", type=int, choices=(320, 390, 1360, 1440),
        help="shortcut viewport (default 390 for .81 comparisons, all design widths for candidate-only)",
    )
    args = parser.parse_args()
    if args.alias_width and args.flow != "spoken-aliases":
        parser.error("--alias-width requires spoken-aliases")
    if args.profile and not (args.flow == "page-timing" and args.engine == "chromium"
                             and args.version == "candidate" and args.isolated):
        parser.error("--profile requires isolated candidate Chromium page-timing")
    if args.isolated and (
        (args.engine != "chromium" and not (args.engine == "webkit" and args.flow == "spoken"))
        or args.flow not in (
            "navigation", "page-timing", "start-reload", "dayBoard", "draft-reload", "shell", "workspace-recent", "spoken", "spoken-draft", "spoken-notes", "spoken-preferences",
            "spoken-recordings", "spoken-opening", "spoken-examples", "spoken-shortcuts", "spoken-aliases",
        )
    ):
        parser.error("--isolated requires a Chromium functional test or the WebKit spoken flow on one loopback origin")
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"dual-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = lab / args.evidence
    evidence.mkdir()
    web = preview_root(args.bundle)
    engines = ("legacy", "candidate") if args.version == "both" else (args.version,)
    passes = []
    for version in engines:
        # Voice now navigates real project files and notes. Upgrade only
        # the disposable candidate fixture, leave the .81 reference alone.
        with app_copy(
            version, web, args.flow == "spoken-opening",
            project_access=version == "candidate" and args.flow.startswith("spoken"),
        ) as (origin, db):
            if args.flow in (
                "shell",
                "shell-resize",
                "home-install",
                "task-resume",
                "navigation",
                "draft-reload",
                "start-reload",
                "page-timing",
                "active-navigation",
            ):
                # "reader" sees thousands of shared cards in the benchmark
                # database. The legacy navigation assertion starts empty.
                assert (
                    sql(
                        db,
                        """INSERT INTO users(username,password,email,issuer,language,created,updated)
                    SELECT 'navigator',password,'navigator@example.test','local','en',now(),now()
                    FROM users WHERE username='reader' RETURNING 1""",
                    )
                    == "1"
                )
            if FLOWS[args.flow] == "appearance-pages.mjs":
                profiles = [("meridian", "en"), ("arcadia", "zh-CN")]
                if args.flow == "spoken-examples":
                    profiles.append(("atlasvoice", "en"))
                if args.flow == "driveAccess":
                    profiles.extend((f"archive{size}", "en") for size in (320, 390, 1440))
                if args.flow == "spoken-aliases":
                    profiles.append(("aliasowner", "en"))
                    profiles.extend((f"alias{size}", "en" if size == 320 else "zh-CN") for size in (320, 390, 1360, 1440))
                for who, locale in profiles:
                    assert (
                        sql(
                            db,
                            f"""INSERT INTO users(username,password,email,issuer,language,created,updated)
                        SELECT '{who}',password,'{who}@example.test','local','{locale}',now(),now()
                        FROM users WHERE username='reader' RETURNING 1""",
                        )
                        == "1"
                    )
            if args.flow == "daylight":
                assert (
                    sql(
                        db,
                        """INSERT INTO sessions(id,user_id,token_hash,device_info,ip_address,last_active,created)
                        SELECT gen_random_uuid()::text,id,'inert-ipv6-device',
                            'Mozilla/5.0 (Android 13; wv) Version/4.0 Chrome/121.0 Mobile Safari/537.36',
                            '2001:0db8:0042:0000:0000:8a2e:0370:7334',now(),now()
                        FROM users WHERE username='arcadia' RETURNING 1""",
                    )
                    == "1"
                )
            env = browser_env(lab, args.engine)
            if args.profile:
                maps = lab / (args.bundle + "-maps")
                assert maps.resolve(strict=True).parent == lab and not maps.is_symlink()
                env["APP_TIMING_MAPS"] = str(maps)
            if args.flow == "spoken-opening":
                manifest = json.loads((web / ".vite/manifest.json").read_text())
                env["LAB_VOICE_CHUNK"] = "/" + manifest["src/speech/Panel.svelte"]["file"]
            output = evidence / version
            output.mkdir()
            env.update(
                LAB_ORIGIN=origin,
                LAB_DATABASE=db,
                APP_EVIDENCE=str(output),
                APP_VERSION=version,
                APP_FLOW=args.flow,
                SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
            )
            if args.flow == "spoken-aliases":
                # The .81 login limiter caps unauthenticated requests across the widths.
                width = args.alias_width or (390 if args.version != "candidate" else None)
                if width:
                    env["APP_ALIAS_WIDTH"] = str(width)
            with TemporaryDirectory() as work:
                download = Path(work) / "download.zip"
                env["LAB_EXPORT"] = str(download)
                status = browser_test(
                    origin, "tests/" + FLOWS[args.flow], cwd=ROOT / "web", env=env, isolated=args.isolated
                )
                if args.flow == "export" and not status:
                    verify_export(download)
                passes.append(status == 0)
    return all(passes)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(0 if main() else 1)
