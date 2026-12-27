"""Private, temporary PostgreSQL and file root for one engine at a time."""
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
import os
import subprocess as sp
import sys

from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate


def main(name, bundle):
    os.umask(0o077)
    verify_lab()
    assert name in ("chromium", "firefox", "webkit")
    web = preview_root(bundle)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = mkdtemp(dir=lab, prefix="storage-" + name + "-")
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM", "LAB_LOGIN")
    env = {k: os.environ[k] for k in allowed if k in os.environ}
    launcher = lab / "wk-browser"
    if name == "webkit" and launcher.is_file():
        env["BROWSER_PATH"] = str(launcher)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        with candidate(db, files, WEB_ROOT=str(web)) as origin:
            env.update(ENGINE=name, STORAGE_EVIDENCE=evidence, LAB_ORIGIN=origin,
                       DATABASE_URL="postgres:///" + db)
            with (ROOT / "tools/rewrite/storage/test.mjs").open("rb") as script:
                sp.run(["node", "--input-type=module"], env=env, cwd=ROOT / "web",
                       timeout=250, check=True, stdin=script)
    print("PASS", name, "private storage, six viewport sizes")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
