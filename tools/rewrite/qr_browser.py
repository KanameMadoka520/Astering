"""Verify QR and manual key presentation against a disposable candidate."""
import os
from pathlib import Path
import subprocess as sp
import sys
from tempfile import TemporaryDirectory

from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate


def main(bundle):
    os.umask(0o077)
    verify_lab()
    web = preview_root(bundle)
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    env = {k: os.environ[k] for k in allowed if k in os.environ}
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        with candidate(db, files, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true",
                       RATELIMIT_NOAUTHLIMIT="50") as origin:
            for name in ("chromium", "firefox", "webkit"):
                settings = dict(env, ENGINE=name, LAB_ORIGIN=origin)
                launcher = Path(os.environ["ASTERING_LAB_DIR"]) / "wk-browser"
                if name == "webkit" and launcher.is_file():
                    settings["BROWSER_PATH"] = str(launcher)
                sp.run(["node", "tests/qr.mjs"], env=settings, cwd=ROOT / "web",
                       timeout=80, check=True)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else None)
