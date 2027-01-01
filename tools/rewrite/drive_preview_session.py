"""Verify Drive preview lifetime on a disposable Rust application and Chromium."""

import argparse
from contextlib import contextmanager
from hashlib import file_digest
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

from drive_scale_stress import backend, browser_env, cli, config
from postgres_versions import database
from restore import ROOT, candidate_binary, verify_lab
from stop_live_work import interrupted


@contextmanager
def rejecting_proxy():
    class Reject(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

    with HTTPServer(("127.0.0.1", 0), Reject) as proxy:
        thread = Thread(target=proxy.serve_forever)
        thread.start()
        try:
            yield proxy.server_port
        finally:
            proxy.shutdown()
            thread.join(5)


def run(binary, web, output, cases, widths, grouped, video, wellness, browser):
    with database("18") as (ip, sql), TemporaryDirectory(dir=output.parent) as temp:
        files = Path(temp) / "files"
        files.mkdir()
        env = config(ip, files)
        cli(binary, env, "migrate", "init")
        users = [f"atlas{width}" for width in widths] if video or wellness else ["mapper"]
        if not video:
            users.append("visitor")
        for user in users:
            cli(binary, env, "user", "create", "-u", user, "-e", user + "@example.test",
                "--password-stdin", data=os.environ["LAB_LOGIN"] + "\n")
        if wellness:
            from wellness_drive_http import early_images
            for width in widths:
                early_images(files, int(sql(f"SELECT id FROM users WHERE username='atlas{int(width)}'")))
        if video:
            art = Path(temp) / "art"
            art.mkdir()
            subprocess.run(["node", ROOT / "tools/rewrite/drive/dense-samples.mjs"], cwd=ROOT / "web",
                           env=browser_env(), input=json.dumps({"art": str(art)}), text=True, timeout=60, check=True)
        with backend(binary, env, web) as (site, _), rejecting_proxy() as proxy:
            settings = {"site": site, "proxy": proxy, "password": os.environ["LAB_LOGIN"],
                        "output": str(output), "widths": widths, "cases": cases, "grouped": grouped,
                        "fixture_files": str(files) if grouped else None}
            test = "drive-preview-session.mjs"
            if wellness:
                settings["browser"] = browser
                test = "wellness-drive.mjs"
            elif video:
                settings["art"] = str(art)
                test = "drive-reference-video.mjs"
            browser_settings = browser_env()
            wk_browser = Path(os.environ["ASTERING_LAB_DIR"]) / "wk-browser"
            if browser == "webkit" and wk_browser.is_file():
                browser_settings.update(BROWSER_PATH=str(wk_browser), GSETTINGS_BACKEND="memory")
            subprocess.run(["node", ROOT / "web/tests" / test], cwd=ROOT / "web",
                           env=browser_settings, input=json.dumps(settings), text=True, timeout=210, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--web", type=Path, required=True)
    parser.add_argument("--width", type=int, action="append", choices=(320, 390, 1366))
    parser.add_argument("--video", action="store_true", help="Record a real file selection and return via its usage.")
    parser.add_argument("--wellness", action="store_true", help="Verify meal photos in the personal Drive.")
    parser.add_argument("--browser", choices=("chromium", "webkit"), default="chromium")
    parser.add_argument("--grouped", action="store_true", help="functional verification of a batch-capable build")
    parser.add_argument("--case", action="append",
                        choices=("switch", "trash", "cleanup", "revoke", "return", "retry", "scroll"))
    args = parser.parse_args()
    if not args.wellness and args.browser != "chromium":
        parser.error("--browser webkit is supported for the wellness journey")
    if args.video and (args.case or args.grouped):
        parser.error("--video is an independent journey")
    if args.wellness and (args.video or args.case or args.grouped):
        parser.error("--wellness is an independent journey")
    if args.width and len(set(args.width)) != len(args.width):
        parser.error("each width runs in a distinct account")
    if not args.grouped and any(case in ("return", "retry", "scroll") for case in args.case or []):
        parser.error("return, retry, and scroll require --grouped")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    output = args.output.resolve()
    assert output.is_relative_to(lab_dir) and re.fullmatch(r"drive-preview-session-[a-zA-Z0-9-]+", output.name)
    web = args.web.resolve(strict=True)
    manifest = web / ".vite/manifest.json"
    assert web.is_relative_to(lab_dir) and manifest.is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target") and binary.is_file()
    output.mkdir()
    mode = "batch-functional" if args.grouped else "single-functional"
    if args.video:
        mode = "reference-video"
    if args.wellness:
        mode = "wellness-drive"
    artifacts = {"profile": binary.parent.name, "web": web.name, "mode": mode, "browser": args.browser}
    for key, path in (("backend_sha256", binary), ("manifest_sha256", manifest)):
        with path.open("rb") as source:
            artifacts[key] = file_digest(source, "sha256").hexdigest()
    (output / "artifacts.json").write_text(json.dumps(artifacts, indent=2) + "\n")
    status = 1
    try:
        defaults = ["cleanup", "revoke", "switch", "return", "retry", "scroll"] if args.grouped else [
            "switch", "trash", "cleanup", "revoke"]
        widths = args.width or ([390, 1366, 320] if args.video else [390, 1366])
        run(binary, web, output, args.case or defaults, widths, args.grouped, args.video, args.wellness, args.browser)
        status = 0
    finally:
        (output / "checks.exit").write_text(f"{status}\n")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
