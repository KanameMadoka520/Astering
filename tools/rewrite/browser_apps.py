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

from drive_flow import legacy_backend, terminate
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql

FLOWS = {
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


def browser_env(lab: Path, engine: str):
    allowed = (
        "PATH",
        "HOME",
        "LANG",
        "PLAYWRIGHT_BROWSERS_PATH",
        "LD_LIBRARY_PATH",
        "TMPDIR",
        "XDG_DATA_DIRS",
        "XDG_RUNTIME_DIR",
        "GIO_EXTRA_MODULES",
        "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS",
        "LIBGL_DRIVERS_PATH",
        "LIBGL_ALWAYS_SOFTWARE",
        "EGL_PLATFORM",
    )
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory", ENGINE=engine)
    return env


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
            env = browser_env(lab, args.engine)
            output = evidence / version
            output.mkdir()
            env.update(
                LAB_ORIGIN=origin,
                LAB_DATABASE=db,
                APP_EVIDENCE=str(output),
                APP_VERSION=version,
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
