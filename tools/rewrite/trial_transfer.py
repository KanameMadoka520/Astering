"""Run the previous-to-current trial browser journey on two disposable lab databases."""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
from tempfile import TemporaryDirectory
from urllib.request import ProxyHandler, build_opener
from zipfile import ZipFile

from browser_env import browser_env
from browser_loopback import browser_test
from distribution.lab_bundle import Bundle
from distribution.package import sha, verify
from drive_flow import terminate
from restore import ROOT, created, database, lab as lab_helpers, verify_lab


def verified_copy(lab, bundle, folder):
    """Use only the two archives. No dependency on an existing dev build or a Vite sidecar."""
    source = bundle.locate(lab)
    folder.mkdir()
    package = folder / source.name
    shutil.copyfile(source, package)
    inventory = verify(package, bundle.revision, bundle.digest)['files']
    subprocess.run(['tar', '--no-same-owner', '-xzf', str(package), '-C', str(folder)], check=True)
    package.unlink()
    binary, web = folder / 'astering', folder / 'site'
    assert sha(binary) == inventory['astering']['sha256']
    assert sha(web / 'index.html') == inventory['site/index.html']['sha256']
    print('Verified', folder.name, bundle.revision, bundle.digest, sha(binary), flush=True)
    return binary, web


@dataclass(frozen=True, repr=False)
class Site:
    binary: Path
    web: Path
    state: Path
    origin: str
    env: dict
    login: dict


def prepare(db, state, origin, binary, web, label):
    assert db in created
    state.mkdir()
    files = state / 'files'
    files.mkdir()
    env = {
        'PATH': '/usr/bin:/bin',
        'HOME': str(state),
        'LANG': 'C.UTF-8',
        'DATABASE_URL': f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
        'ASTERING_SERVICE_ROOTPATH': str(state),
        'ASTERING_SERVICE_SECRET': secrets.token_hex(32),
        'ASTERING_SERVICE_INTERFACE': origin.removeprefix('http://'),
        'ASTERING_SERVICE_PUBLICURL': origin + '/',
        'ASTERING_WEB_ROOT': str(web),
        'ASTERING_FILES_BASEPATH': str(files),
        'ASTERING_SERVICE_ENABLEREGISTRATION': 'false',
        'ASTERING_SERVICE_TIMEZONE': 'Etc/UTC',
        'ASTERING_MAILER_ENABLED': 'false',
        'ASTERING_WEBHOOKS_ENABLED': 'false',
        **{f'ASTERING_JOBS_{job}': '0' for job in ('AUTOMATIONS', 'REMINDERS', 'MAIL', 'NOTIFICATION_MAIL', 'BARK')},
    }
    login = {'username': f'trial-{label}-{secrets.token_hex(4)}', 'password': secrets.token_hex(18)}
    args = {'cwd': state, 'env': env, 'check': True, 'timeout': 90}
    with (state.parent.parent / f'{label}-setup.log').open('x') as log:
        args.update(stdout=log, stderr=subprocess.STDOUT)
        subprocess.run([binary, 'migrate', 'init'], **args)
        subprocess.run([binary, 'user', 'create', '-u', login['username'], '-e',
                        login['username'] + '@example.test', '--language', 'zh-CN', '--password-stdin'],
                       input=login['password'] + '\n', text=True, **args)
    return Site(binary, web, state, origin, env, login)


@contextmanager
def serve(site, log):
    with log.open('x') as sink, subprocess.Popen([site.binary, 'web'], cwd=site.state,
                                                env=site.env, stdout=sink, stderr=subprocess.STDOUT) as proc:
        try:
            lab_helpers['wait_for_service'](site.origin + '/api')
            assert proc.poll() is None, 'Selected trial server did not start'
            opener = build_opener(ProxyHandler({}))
            # The root is a rendered application shell. Its entry script is
            # immutable and identifies the package even across a shared port.
            html = (site.web / 'index.html').read_text()
            entry, = re.findall(r'<script [^>]*src="/(assets/index-[a-zA-Z0-9_-]+\.js)"', html)
            with opener.open(site.origin + '/', timeout=10) as response:
                assert entry.encode() in response.read(), 'Unexpected web entry'
            with opener.open(site.origin + '/' + entry, timeout=10) as response:
                assert response.read() == (site.web / entry).read_bytes(), 'Wrong served bundle'
            yield
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    raise
    assert proc.returncode == 0, f'Server did not shut down cleanly ({proc.returncode})'


def browser_phase(site, phase, lab, engine, output, archive, receipt, width):
    data = dict(origin=site.origin, login=site.login, archive=str(archive), receipt=str(receipt),
                phase=phase, width=width, evidence=str(output))
    try:
        status = browser_test(
            site.origin, 'tests/trial-transfer.mjs', cwd=ROOT / 'web',
            env=browser_env(lab, engine), isolated=True, timeout=160, payload=json.dumps(data),
        )
    except BaseException as error:
        # A failed launch/timeout has no browser exit code. Keep the error
        # class, never the input (it includes the temporary user's password).
        (output / f'{phase}-browser.error').write_text(type(error).__name__ + '\n')
        raise
    (output / f'{phase}-browser.exit').write_text(f'{status}\n')
    assert status == 0, f'{engine} {width} {phase} failed with status {status}'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name', help='New evidence directory inside ASTERING_LAB_DIR')
    parser.add_argument('--previous', nargs=3, metavar=('DIRECTORY', 'COMMIT', 'DIGEST'), required=True)
    parser.add_argument('--next', nargs=3, metavar=('DIRECTORY', 'COMMIT', 'DIGEST'), required=True)
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    parser.add_argument('--width', choices=(320, 390, 1440), type=int, default=390)
    args = parser.parse_args()
    before, after = Bundle(*args.previous), Bundle(*args.next)
    if before.revision == after.revision or before.digest == after.digest:
        parser.error('Cross-version transfer requires two distinct commits and archives')
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    assert re.fullmatch(r'trial-transfer-[a-z0-9-]{1,60}', args.name)
    output = lab / args.name
    os.umask(0o077)
    verify_lab()
    output.mkdir(mode=0o700, exist_ok=False)
    print('Browser', args.engine, 'width', args.width, flush=True)

    with TemporaryDirectory(prefix='synthetic-', dir=output) as temp, database('a') as old_db, database('b') as new_db:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            origin = f'http://127.0.0.1:{sock.getsockname()[1]}'
        root = Path(temp)
        previous = verified_copy(lab, before, root / 'previous')
        following = verified_copy(lab, after, root / 'next')
        old = prepare(old_db, root / 'old', origin, *previous, 'old')
        new = prepare(new_db, root / 'new', origin, *following, 'new')
        archive, receipt = root / 'personal.zip', root / 'source.json'
        with serve(old, output / 'old-export-server.log'):
            browser_phase(old, 'export', lab, args.engine, output, archive, receipt, args.width)
        with ZipFile(archive) as zip:
            assert zip.testzip() is None and 'data.json' in zip.namelist(), 'Browser download was not a complete archive'
        archive_sha = sha(archive)
        print(f'Browser downloaded intact ZIP, SHA-256 {archive_sha}', flush=True)
        # Both packages use the same origin. The old process exits before the
        # new one binds it, and every phase starts with a fresh browser context.
        with serve(new, output / 'new-import-server.log'):
            browser_phase(new, 'import', lab, args.engine, output, archive, receipt, args.width)
        with serve(new, output / 'new-restart-server.log'):
            browser_phase(new, 'restart', lab, args.engine, output, archive, receipt, args.width)
        with serve(old, output / 'old-reopen-server.log'):
            browser_phase(old, 'reopen', lab, args.engine, output, archive, receipt, args.width)
        assert sha(archive) == archive_sha
    print('PASS old browser ZIP → new browser import → unchanged original in reopened old trial', flush=True)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    main()
