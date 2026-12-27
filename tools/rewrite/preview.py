"""Launch a separate short-lived candidate on loopback for one lab command."""
import os
from pathlib import Path
import re
import runpy
import socket
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
lab = runpy.run_path(str(ROOT / "server/crates/identity/tests/interop.py"))


def preview_root(variant=None):
    if variant is None:
        return ROOT / 'web/dist'
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,40}', variant):
        raise SystemExit('Invalid synthetic web bundle name')
    state = Path(os.environ['ASTERING_LAB_DIR']).absolute()
    path = state / 'board/bundles' / variant
    if not path.is_dir() or path.resolve(strict=True) != path:
        raise SystemExit('Expected real lab directory for synthetic bundle')
    if not (path / 'index.html').is_file() or not (path / '.vite/manifest.json').is_file():
        raise SystemExit('Missing synthetic Vite output')
    for item in path.rglob('*'):
        if item.is_symlink() or not (item.is_dir() or item.is_file()):
            raise SystemExit('Symlinks and special files are not allowed in lab bundles')
    return path


def feature_flags(restricted):
    env = {}
    if restricted:
        env.update(VIKUNJA_SERVICE_ENABLETASKCOMMENTS="true", ASTERING_SERVICE_ENABLETASKCOMMENTS="0",
                   ASTERING_SERVICE_ENABLETASKATTACHMENTS="false", ASTERING_SERVICE_ENABLEEMAILREMINDERS="false",
                   ASTERING_SERVICE_MOTD="工作台 <b>maintenance</b>",
                   ASTERING_LEGAL_PRIVACYURL="https://legal.example.test/private",
                   ASTERING_LEGAL_IMPRINTURL="javascript:alert(1)")
    return env


def run(cmd, *, restricted=False, web_variant=None):
    web = preview_root(web_variant)
    db = lab['output'](*lab['COMPOSE'], "ps", "-q", "db")
    pg = lab['address'](db)
    if not pg or pg != os.environ.get('LAB_PG') or not os.environ.get('DATABASE_URL','').endswith('@'+pg+':5432/candidate'):
        raise SystemExit('Expected synthetic candidate lab')
    if lab['output']("docker","network","inspect","-f","{{.Internal}}",lab['NETWORK'])!='true':
        raise SystemExit('Expected private lab network')
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        listen = f"127.0.0.1:{sock.getsockname()[1]}"
    origin = "http://" + listen
    binary = ROOT / "server/target" / os.environ.get("ASTERING_TEST_PROFILE","debug") / "astering"
    env = {key:os.environ[key] for key in ["DATABASE_URL","ASTERING_SERVICE_SECRET","ASTERING_FILES_BASEPATH"]}
    env.update(feature_flags(restricted))
    app = subprocess.Popen([binary], env={**env, "ASTERING_SERVICE_INTERFACE":listen,
        "ASTERING_SERVICE_PUBLICURL":origin+"/","ASTERING_WEB_ROOT":str(web)}, stdout=subprocess.DEVNULL)
    try:
        lab['wait_for_service'](origin+"/api")
        if app.poll() is not None:
            raise RuntimeError("Port collision")
        return subprocess.run(cmd,env={**os.environ,"LAB_ORIGIN":origin}).returncode
    finally:
        app.terminate()
        app.wait(timeout=10)


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--web-variant':
        if len(sys.argv) < 4:
            raise SystemExit('Expected --web-variant NAME COMMAND')
        sys.exit(run(sys.argv[3:], web_variant=sys.argv[2]))
    sys.exit(run(sys.argv[1:]))
