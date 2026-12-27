"""Exercise the schedule editor against a temporary private Rust service."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory, mkdtemp

from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate


def main(engine):
    os.umask(0o077)
    verify_lab()
    assert engine in ("chromium", "firefox", "webkit")
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    assert web == lab / "automation-ux-web"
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
    out = mkdtemp(dir=lab, prefix="automation-" + engine + "-")
    print("Automation evidence", out)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        with candidate(db, files, WEB_ROOT=str(web)) as origin:
            env.update(ENGINE=engine, AUTOMATION_EVIDENCE=out, LAB_ORIGIN=origin, LAB_DATABASE=db)
            subprocess.run(["node", "src/automations/journey.mjs"], env=env, cwd=ROOT / "web",
                           timeout=240, check=True)
    print("PASS", engine, "private schedules")


if __name__ == "__main__":
    main(sys.argv[1])
