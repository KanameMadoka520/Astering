"""Use a fresh synthetic database and a private loopback server for one calendar journey."""
import argparse
import json
import os
import signal
from pathlib import Path
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from restore import ROOT, database, dump, restore, verify_lab
from preview import preview_root
from traffic_http import candidate

SUITES = ('journey', 'baseline', 'visual', 'actions', 'create', 'extras', 'recovery',
          'measure', 'scaling', 'layouts', 'trace', 'video')


def terminate(signum, _frame):
    # Let the temporary database, test service and file tree unwind on SIGTERM.
    raise SystemExit(128 + signum)


def run(name, engine, suite):
    os.umask(0o077)
    verify_lab()
    web = preview_root(name)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    out = lab / name / 'calendar' / engine
    for folder in (lab / name, out.parent, out):
        folder.mkdir(exist_ok=True)
        assert folder.resolve(strict=True) == folder
    if any(entry.is_symlink() for entry in out.iterdir()):
        raise SystemExit("Expected a private calendar evidence directory")
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    env = {k: os.environ[k] for k in allowed if k in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    env.update(GIO_USE_PROXY_RESOLVER='dummy', GSETTINGS_BACKEND='memory')
    with database('b') as db, tempfile.TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump('reference', archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        with candidate(db, files, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION='true') as origin:
            if suite == 'journey':
                args = dict(base=origin, password=os.environ['LAB_LOGIN'],
                            engine=engine, folder=str(out))
                script = 'src/calendar/calendar-journey.mjs'
                payload = json.dumps(args)
            else:
                env.update(ENGINE=engine, SUITE=suite, LAB_ORIGIN=origin,
                           LAB_DATABASE=db, CALENDAR_EVIDENCE=str(out))
                script = 'tests/calendar-design.mjs'
                payload = None
            return subprocess.run(['node', script], cwd=ROOT / 'web', env=env,
                                  input=payload, text=True, timeout=360).returncode


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle')
    parser.add_argument('engine', choices=('chromium', 'firefox', 'webkit'))
    parser.add_argument('suite', choices=SUITES)
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, terminate)
    sys.exit(run(args.bundle, args.engine, args.suite))
