"""Run notebook checks with a disposable copy of the isolated synthetic database."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
from uuid import uuid4

from archive_http import cli
from preview import preview_root
from recovery_contract import request
from restore import ROOT, candidate_binary, database, dump, lab, old, restore, verify_lab
from traffic_http import candidate, config


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


def capture_clock(base):
    login = dict(username="mapper", password=os.environ["LAB_LOGIN"])
    token = request(base, "/login", login).json()["token"]
    key = "/notes/" + str(request(
        base, "/notes", dict(title="Synthetic capture check", content="Original introduction."),
        token, code=201
    ).json()["id"])
    unknown = request(base, key + "/segments", dict(
        client_id=str(uuid4()), text="Undated segment.", start_ms=0, end_ms=2000
    ), token, code=201).json()
    assert not unknown.get("captured_at") or unknown["captured_at"].startswith("0001-")
    phrase = "A captured thought."
    body = dict(
        client_id=str(uuid4()), text=phrase, start_ms=1000, end_ms=3000,
        recording_id=str(uuid4()), recording_started_at="2026-11-09T07:08:09.123Z",
        recording_offset_ms=1000, timezone="Asia/Shanghai", append_to_article=True
    )
    def post():
        return request(base, key + "/segments/import", body, token, code=201).json()

    first = post()
    stored = first["segment"]
    assert post()["segment"]["id"] == stored["id"]
    assert stored["captured_at"] == "2026-11-09T07:08:10.123Z"
    assert (stored["start_ms"], stored["end_ms"]) == (3000, 5000)
    assert first["stats"]["article_revision"] == 2
    article = request(base, key, token=token, method="GET").json()
    assert article["segment_count"] == 2
    assert article["content"].count(phrase) == 1
    assert article["content"].startswith("Original introduction.")
    assert "15:08:10" in article["content"]
    return {field: stored[field] for field in (
        "captured_at", "start_ms", "end_ms", "recording_offset_ms", "timezone"
    )}


@contextmanager
def browser_backend(db, files, web, **settings):
    env = config(db, files, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", **settings)
    origin = "http://" + env["ASTERING_SERVICE_INTERFACE"]
    # Account-management requests verify their browser origin.
    env["ASTERING_SERVICE_PUBLICURL"] = origin + "/"
    with subprocess.Popen([candidate_binary()], env=env, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as service:
        try:
            lab["wait_for_service"](origin + "/api")
            if service.poll() is not None:
                raise RuntimeError("Rust refused the synthetic notebook configuration")
            yield origin
        finally:
            service.terminate()
            service.wait(timeout=12)


def run(args):
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    name = args.evidence
    if not re.fullmatch(r"notebook-[a-z0-9][a-z0-9-]{0,40}", name):
        raise SystemExit("Expected a notebook evidence directory name")
    evidence = lab / name
    evidence.mkdir()
    with database("b") as db, tempfile.TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        if args.suite == "clock":
            with old(db, files) as origin:
                legacy = capture_clock(origin)
            cli(db, files, "migrate", "up")
            with candidate(db, files) as origin:
                assert legacy == capture_clock(origin + "/api")
            print("Clock parity: undated old row, +3 s rebase, 15:08:10 local clock, replay saved exactly once")
            return 0
        allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
                   "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
                   "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
                   "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
        env = {key: os.environ[key] for key in allowed if key in os.environ}
        if args.engine == "webkit" and (lab / "wk-browser").is_file():
            env["BROWSER_PATH"] = str(lab / "wk-browser")
        env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory")
        cli(db, files, "migrate", "up")
        web = preview_root(args.bundle)
        with browser_backend(db, files, web) as origin:
            env.update(LAB_ORIGIN=origin, NOTEBOOK_EVIDENCE=str(evidence),
                       ENGINE=args.engine, SUITE=args.suite, NOTEBOOK_LAYOUT_GROUP=args.layout_group)
            return subprocess.run(
                ["node", "tests/notebook-" + ("recorder" if args.suite in ("baseline", "identity") else args.suite) + ".mjs"],
                cwd=ROOT / "web", env=env, timeout=360
            ).returncode


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("suite", choices=("clock", "baseline", "recorder", "identity", "layouts", "workflows"))
    parser.add_argument("--layout-group", choices=("portable", "wide", "compatibility"), default="compatibility")
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(run(parser.parse_args()))
