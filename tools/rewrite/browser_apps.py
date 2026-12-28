"""Two real applications on disposable .81 databases, with only synthetic browser users."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
import zipfile

from browser_env import browser_env
from drive_flow import legacy_backend, terminate
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql

FLOWS = {
    "shell": "shell-essentials.mjs",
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
    "largeType": "appearance-pages.mjs",
    "driveAccess": "appearance-pages.mjs",
    "navigation": "weak-navigation.mjs",
    "draft-reload": "weak-navigation.mjs",
    "active-navigation": "weak-navigation.mjs",
    "page-timing": "weak-navigation.mjs",
    "feedback": "completion-feedback.mjs",
    "guide": "guided-journey.mjs",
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
def app_copy(version: str, web: Path):
    with database("b") as db, TemporaryDirectory() as work:
        path = Path(work)
        archive = path / "seed"
        files = path / "files"
        files.mkdir()
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        sql(db, "UPDATE users SET language='en' WHERE username='reader'")
        sql(db, "UPDATE users SET language='zh-CN' WHERE username='mapper'")
        service = (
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
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"dual-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    evidence = lab / args.evidence
    evidence.mkdir()
    web = preview_root(args.bundle)
    engines = ("legacy", "candidate") if args.version == "both" else (args.version,)
    passes = []
    for version in engines:
        with app_copy(version, web) as (origin, db):
            if args.flow in (
                "shell",
                "home-install",
                "task-resume",
                "navigation",
                "draft-reload",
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
                if args.flow == "driveAccess":
                    profiles.extend((f"archive{size}", "en") for size in (320, 390, 1440))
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
            with TemporaryDirectory() as work:
                download = Path(work) / "download.zip"
                env["LAB_EXPORT"] = str(download)
                result = subprocess.run(
                    ["node", "tests/" + FLOWS[args.flow]], cwd=ROOT / "web", env=env, timeout=220
                )
                if args.flow == "export" and not result.returncode:
                    verify_export(download)
                passes.append(result.returncode == 0)
    return all(passes)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(0 if main() else 1)
