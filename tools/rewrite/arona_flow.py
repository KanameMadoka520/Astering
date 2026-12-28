"""Run the Arona browser flows on an isolated service and disposable accounts."""

import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from archive_http import cli
from entry_contract import call, signup
from restore import ROOT, database, verify_lab
from storage_conversations import Corpus, chat
from traffic_http import candidate


def files_report(evidence, engine):
    for width in (1440, 390):
        stem = evidence / f"files-{width}"
        with ZipFile(stem.with_suffix(".zip")) as archive:
            record = json.loads(archive.read("conversation.json"))
            file, = record["draft_attachments"]
            assert file["name"] == "survey.png" and file["drive_file_id"] > 0
            names = archive.namelist()
            original, = [name for name in names if name.startswith("attachments/")]
            assert archive.read(original) == (evidence / "survey.png").read_bytes()
            assert original in archive.read("conversation.md").decode()
        if engine == "chromium":
            pdf = stem.with_suffix(".pdf")
            assert pdf.read_bytes().startswith(b"%PDF-")
            text = subprocess.check_output(["pdftotext", str(pdf), "-"], text=True)
            assert "Survey export" in text and "survey.png" in text
            images = subprocess.check_output(["pdfimages", "-list", str(pdf)], text=True)
            assert any(line.split()[2:5] == ["image", "32", "32"] for line in images.splitlines())
        print("PASS original ZIP bytes and Markdown reference", engine, width, flush=True)


def reading_record(files, owner, index):
    stamp = "2026-12-27T12:00:00Z"
    contents = {
        "id": chat(index), "title": "Survey follow-up", "created": stamp, "updated": stamp,
        "read_through_reply_id": "", "contexts": [[]],
        "turns": [{
            "id": "058cf7ac-cee6-798d-9888-000000000001", "request_id": "survey-01",
            "status": "completed", "prompt": "Check the survey markers.",
            "started": stamp, "finished": stamp,
            "result": {"reply": "The synthetic survey is complete.", "model": "Fixture",
                       "auto_compactions": [{
                           "id": "survey-summary", "status": "completed", "before_tokens": 48,
                           "after_tokens": 12, "summary": "Public fixture summary.",
                           "usage": {"reported": True, "input": 0, "output": 4},
                           "progress": {"batch": 1, "batches": 1},
                       }, {
                           "id": "survey-summary-interrupted", "status": "failed", "before_tokens": 48,
                           "error": "Synthetic summary interruption",
                       }],
                       "steps": [{"round": 1, "text": "Inspecting the survey markers.",
                                  "reasoning": "Hidden fixture reasoning", "model": "Fixture"},
                                 {"round": 2, "text": "The synthetic survey is complete."}]},
        }],
    }
    records = Corpus(files, owner)
    nonce = os.urandom(12)
    data = records.storage.encrypt(
        nonce, json.dumps(contents).encode(), f"conversation:{owner}:{chat(index)}".encode(),
    )
    records.path(index).write_bytes(nonce + data)
    return chat(index)


def main(suite):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    evidence = Path(os.environ["ARONA_EVIDENCE"]).resolve()
    engine = os.environ.get("ENGINE", "chromium")
    assert suite in ("board", "files", "profiles", "reading", "receipts", "review", "steering", "timeline")
    assert engine in ("chromium", "firefox", "webkit")
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir(parents=True, mode=0o700, exist_ok=True)
    allowed = (
        "PATH", "HOME", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM",
        "GIO_USE_PROXY_RESOLVER", "GSETTINGS_BACKEND",
    )
    env = {name: os.environ[name] for name in allowed if name in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    with TemporaryDirectory(prefix="a3-arona-flow-") as temp, database("c") as db:
        files = Path(temp, "files")
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with candidate(
            db, files, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true",
            RATELIMIT_NOAUTHLIMIT="90", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
        ) as base:
            users = [dict(signup(), language="en") for _ in range(3)]
            for index, user in enumerate(users):
                result = call(base + "/api", "/register", 201, data=user)
                # The UI's language preference follows the current account.
                user["uid"] = result["id"]
                if suite == "reading" and index < 2:
                    user["conversation"] = reading_record(files, result["id"], index + 10)
            subprocess.run(
                ["node", f"tests/arona-flow-{suite}.mjs"],
                cwd=ROOT / "web",
                input=json.dumps(dict(base=base, users=users, evidence=str(evidence), engine=engine)),
                env=env,
                text=True,
                timeout=180,
                check=True,
            )
        if suite == "files":
            files_report(evidence, engine)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "files")
