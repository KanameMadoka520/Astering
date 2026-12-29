"""Measure terrain and atlas scenes only in a local, disposable lab."""
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
import os
import re
import subprocess
import sys

from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate


def main(engine, suite):
    os.umask(0o077)
    verify_lab()
    assert engine in ("chromium", "firefox", "webkit")
    assert suite in ("probe", "function", "stress", "recovery", "share", "dashboard", "ondemand")
    assert suite in ("function", "dashboard", "ondemand") or engine == "chromium"
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    # Also accept frozen board builds. Compare the exact same bytes across
    # scenes without copying over the evidence directory of another run.
    assert web == lab / "scene-ux-web" or (
        web.parent == lab / "board/bundles" and re.fullmatch(r"pw[0-9]+[a-z0-9]*", web.name)
    )
    assert (web / "index.html").is_file() and (web / ".vite/manifest.json").is_file()
    assert all(not p.is_symlink() and (p.is_file() or p.is_dir()) for p in web.rglob("*"))
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM", "LAB_LOGIN", "GIO_USE_PROXY_RESOLVER",
               "GSETTINGS_BACKEND")
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    out = mkdtemp(dir=lab, prefix=f"scene-{engine}-{suite}-")
    print("Scene evidence", out)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        # The short-viewport fixture creates two new accounts in its own copy.
        with candidate(db, files, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true" if suite == "dashboard" else "false") as origin:
            env.update(ENGINE=engine, SUITE=suite, SCENE_EVIDENCE=out, LAB_ORIGIN=origin, LAB_DATABASE=db)
            script = ROOT / "tools/rewrite/scenes" / ("dashboard-first.mjs" if suite == "dashboard" else "checks.mjs")
            with script.open("rb") as src:
                subprocess.run(["node", "--input-type=module"], stdin=src, env=env,
                               cwd=ROOT / "web", timeout=480, check=True)
    print("PASS", engine, suite)


if __name__ == "__main__":
    main(*sys.argv[1:])
