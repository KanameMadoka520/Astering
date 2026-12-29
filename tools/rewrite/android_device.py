"""Run .78 acceptance against one explicitly authorized, isolated lab handset."""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
from http.client import HTTPSConnection
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import ssl
import stat
import subprocess as sp
import sys
from time import monotonic, sleep
import zipfile

from android_device_flow import (
    DETAIL, LOGIN, ORIGIN, PACKAGE, PROJECT, TASK, Journey, Refused, activity_pid,
    apk_path, elements, owner, provider, transport,
)

SCRIPT = Path(__file__).resolve().with_name('android_lab_site.py')
FORWARD = 'tcp:8443'


def private_file(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise Refused('expected a private, regular lab file')
        data = stream.read(1025)
    if len(data) > 1024:
        raise Refused('lab metadata exceeds its size limit')
    return data.decode().strip()


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def verify_apk(apk, authority, expected, sdk):
    if apk.is_symlink() or digest(apk) != expected:
        raise Refused('APK does not match the explicitly authorized artifact')
    with zipfile.ZipFile(apk) as archive:
        names = archive.namelist()
        if archive.read('res/raw/lab_authority.crt') != authority.read_bytes():
            raise Refused('APK does not contain this run’s laboratory root')
        if any(n.endswith(('.key', '.p12', '.keystore')) for n in names):
            raise Refused('APK contains private key material')
        abi = {n.split('/')[1] for n in names if re.fullmatch(r'lib/[\w-]+/libsherpa-onnx-jni\.so', n)}
    signers = tuple((sdk / 'build-tools').glob('36.0.*/apksigner'))
    if len(signers) != 1:
        raise Refused('the isolated APK build-tools version could not be established')
    build_tools = signers[0].parent
    manifest = fixed_run([str(build_tools / 'aapt2'), 'dump', 'badging', str(apk)])
    app_id = r"package: name='space\.tcymc\.astering' versionCode='78' versionName='2\.7\.1-aster\.78'"
    if manifest.returncode or not re.search(app_id, manifest.stdout) or 'application-debuggable' not in manifest.stdout:
        raise Refused('APK is not the expected debuggable Astering .78')
    if fixed_run([str(build_tools / 'apksigner'), 'verify', str(apk)]).returncode:
        raise Refused('could not verify the authorized debug APK signature')
    return abi


def fixed_run(args, *, content=None, timeout=30, env=None):
    return sp.run(args, input=content, capture_output=True, text=True, timeout=timeout, env=env)


def adb_server_version(connection):
    connection.sendall(b'000chost:version')
    with connection.makefile('rb') as binary:
        if binary.read(8) != b'OKAY0004':
            raise Refused('isolated ADB server did not return its protocol version')
        version = binary.read(4)
    if not re.fullmatch(rb'[0-9a-fA-F]{4}', version):
        raise Refused('isolated ADB server protocol version is invalid')
    return int(version, 16)


class LabNetwork:
    def __init__(self, path, adb):
        identity = private_file(path / 'space.id')
        pid = private_file(path / 'space.pid')
        if not re.fullmatch(r'net:\[\d+\]', identity) or not re.fullmatch(r'[1-9]\d*', pid):
            raise Refused('invalid isolated namespace metadata')
        self.ns = Path('/proc') / pid / 'ns/net'
        self.identity = identity
        self.binary = adb
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(('ADB_', 'ANDROID_ADB_'))}
        self.env['ADB_SERVER_SOCKET'] = 'tcp:127.0.0.1:5037'
        if os.readlink('/proc/self/ns/net') == identity:
            raise Refused('run from the lab host namespace')
        with self.join():
            self.check_network()
            client = fixed_run([str(self.binary), 'version'], env=self.env)
            version = re.search(r'^Android Debug Bridge version 1\.0\.(\d+)$', client.stdout, re.MULTILINE)
            if client.returncode or not version:
                raise Refused('ADB client protocol version is unavailable')
            self.version = int(version[1])
            self.check_server()

    def check_network(self):
        if [name for _, name in socket.if_nameindex()] != ['lo']:
            raise Refused('ADB namespace is not loopback-only')

    def check_server(self):
        # A mismatched adb CLI can otherwise restart the dedicated server.
        with socket.create_connection(('127.0.0.1', 5037), timeout=1) as connection:
            if adb_server_version(connection) != self.version:
                raise Refused('isolated ADB server protocol does not match the client')

    @contextmanager
    def join(self):
        with open('/proc/self/ns/net', 'rb') as original, self.ns.open('rb') as isolated:
            if os.readlink(f'/proc/self/fd/{isolated.fileno()}') != self.identity:
                raise Refused('isolated namespace was replaced')
            os.setns(isolated.fileno(), os.CLONE_NEWNET)
            try:
                yield
            finally:
                os.setns(original.fileno(), os.CLONE_NEWNET)

    def adb(self, args, *, content=None, timeout=30):
        with self.join():
            self.check_network()
            self.check_server()
            return fixed_run([str(self.binary), *args], content=content, timeout=timeout, env=self.env)


class Device:
    def __init__(self, execute, serial):
        self.execute = execute
        self.serial = serial
        self.transport = self.verify()
        self.dump = '/data/local/tmp/a3-' + secrets.token_hex(12) + '.xml'

    def verify(self):
        result = self.execute(['devices', '-l'])
        if result.returncode:
            raise Refused('ADB could not enumerate the isolated device')
        active = transport(result.stdout, self.serial)
        if getattr(self, 'transport', active) != active:
            raise Refused('authorized Android transport changed')
        return active

    def run(self, *args, content=None, timeout=30):
        self.verify()
        proc = self.execute(['-t', self.transport, *args], content=content, timeout=timeout)
        if proc.returncode:
            raise Refused('authorized Android command did not complete')
        return proc.stdout

    def shell(self, *args, **kwargs):
        return self.run('shell', '-T', *args, **kwargs)

    def package(self):
        output = self.shell(
            'cmd', 'package', 'list', 'packages', '-u', '--user', '0', PACKAGE,
        ).strip()
        if output not in ('', 'package:' + PACKAGE):
            raise Refused('Android package state could not be verified')
        return bool(output)

    def check_owner(self):
        owner(self.shell('pm', 'list', 'users'))

    def check_offline(self):
        if self.shell('settings', 'get', 'global', 'airplane_mode_on').strip() != '1':
            raise Refused('device must already be in airplane mode')
        if self.shell('settings', 'get', 'global', 'wifi_on').strip() != '0':
            raise Refused('device Wi-Fi must already be off')
        if self.shell('ip', '-o', 'addr', 'show', 'scope', 'global').strip():
            raise Refused('device has a non-loopback network address')

    def preflight(self, abi):
        if self.shell('getprop', 'sys.boot_completed').strip() != '1':
            raise Refused('Android has not finished starting')
        self.check_offline()
        self.check_owner()
        if self.package():
            raise Refused('Astering or its retained package data already exists')
        if self.run('reverse', '--list').strip() or self.run('forward', '--list').strip():
            raise Refused('device or ADB server already has forwarding rules')
        sdk = self.shell('getprop', 'ro.build.version.sdk').strip()
        if sdk not in ('34', '35'):
            raise Refused('device acceptance requires Android 14 or 15')
        supported = set(self.shell('getprop', 'ro.product.cpu.abilist').strip().split(','))
        primary = self.shell('getprop', 'ro.product.cpu.abi').strip()
        if len(abi) != 1 or not abi <= supported or abi != {primary}:
            raise Refused('APK ABI must match the native device ABI')
        return {'api': int(sdk), 'abi': primary, **provider(self.shell('dumpsys', 'webviewupdate'))}

    def installed_sha(self):
        path = apk_path(self.shell('pm', 'path', PACKAGE))
        result = self.shell('sha256sum', path).split()
        if len(result) != 2 or not re.fullmatch(r'[a-f0-9]{64}', result[0]) or result[1] != path:
            raise Refused('could not verify the installed APK fingerprint')
        return result[0]

    def start(self):
        output = self.shell('am', 'start', '-W', '-n', PACKAGE + '/.MainActivity')
        if 'Status: ok' not in output:
            raise Refused('Android did not confirm activity startup')

    def pid(self):
        return activity_pid(self.shell('pidof', PACKAGE))

    def foreground(self):
        state = self.shell('dumpsys', 'activity', 'activities')
        if not re.search(r'(?:topResumedActivity|mResumedActivity)[^\r\n]*\bu0 ' + re.escape(PACKAGE) + r'/\.?MainActivity\b', state):
            raise Refused('Astering is not the foreground Android activity')

    def hierarchy(self):
        self.foreground()
        # Fixed commands and a unique path. No XML is persisted on the host.
        self.shell('test', '!', '-e', self.dump)
        try:
            self.shell('uiautomator', 'dump', self.dump, timeout=20)
            return elements(self.run('exec-out', 'cat', self.dump))
        finally:
            self.shell('rm', '-f', self.dump)

    def tap(self, x, y):
        self.foreground()
        self.shell('input', 'tap', str(x), str(y))

    def type_text(self, value):
        self.foreground()
        if value not in (ORIGIN, LOGIN) and not re.fullmatch(r'[a-f0-9]{28}', value):
            raise Refused('unexpected synthetic input')
        # An explicit stdin script keeps the password out of the host argv and
        # does not enable command echo or an interactive Android shell.
        self.shell('sh', content="input text '" + value + "'\n")

    def hide_keyboard(self):
        ime = self.shell('dumpsys', 'input_method')
        if re.search(r'\b(?:mInputShown|mIsInputViewShown)=true\b', ime):
            self.back()

    def back(self):
        self.foreground()
        self.shell('input', 'keyevent', 'KEYCODE_BACK')


def reply(network, ctx, method, path, body=None, token=None):
    with network.join():
        connection = HTTPSConnection('127.0.0.1', 8443, context=ctx, timeout=5)
        try:
            headers = {'Content-Type': 'application/json'}
            if token:
                headers['Authorization'] = 'Bearer ' + token
            connection.request(method, path, json.dumps(body) if body is not None else None, headers)
            response = connection.getresponse()
            if response.status not in (200, 201):
                raise Refused('unexpected response from the private synthetic site')
            return response.read(1024 * 1024)
        finally:
            connection.close()


@contextmanager
def site(network, tls, context, diagnostic):
    session = tls / 'session'
    if session.exists() or session.is_symlink():
        raise Refused('another isolated site session already exists')
    env = dict(os.environ, A3_ANDROID_DIAGNOSTIC='1' if diagnostic else '0')
    app = sp.Popen([sys.executable, '-Bu', str(SCRIPT)], env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        until = monotonic() + 90
        while monotonic() < until:
            if app.poll() is not None:
                raise Refused('private Android HTTPS site exited before readiness')
            if (session / 'pid').is_file():
                if private_file(session / 'pid') != str(app.pid):
                    raise Refused('private Android HTTPS site is owned by a different process')
                content = reply(network, context, 'GET', '/')
                if diagnostic and b'Astering lab / HTTPS ready' not in content:
                    raise Refused('unexpected private diagnostic response')
                yield None if diagnostic else private_file(session / 'password')
                return
            sleep(0.25)
        raise Refused('private Android HTTPS site did not become ready')
    finally:
        if app.poll() is None:
            app.terminate()
            try:
                app.wait(20)
            except sp.TimeoutExpired:
                raise Refused('private site did not complete its own cleanup') from None
        if session.exists():
            raise Refused('private site did not release its session directory')


def seed(network, context, password):
    if not re.fullmatch(r'[a-f0-9]{28}', password):
        raise Refused('unexpected synthetic login secret format')
    token = json.loads(reply(network, context, 'POST', '/api/v2/login', {'username': LOGIN, 'password': password}))['token']
    user = json.loads(reply(network, context, 'GET', '/api/v2/user', token=token))
    if user.get('username') != LOGIN:
        raise Refused('private site did not authenticate the synthetic identity')
    project = json.loads(reply(network, context, 'POST', '/api/v2/projects', {'title': PROJECT}, token))
    pid = project['id']
    if type(pid) is not int or pid < 1:
        raise Refused('unexpected synthetic project identity')
    task = json.loads(reply(network, context, 'POST', f'/api/v2/projects/{pid}/tasks', {
        'title': TASK, 'description': '<p>' + DETAIL + '</p>',
    }, token))
    if task.get('title') != TASK or task.get('project_id') != pid:
        raise Refused('authenticated synthetic task creation could not be verified')


def workflow(device, apk, fingerprint, network, tls, context, stage, cleanup):
    installed = reverse = False
    try:
        stage('install-authorized-debug-apk')
        device.check_offline()
        device.check_owner()
        if device.package() or digest(apk) != fingerprint:
            raise Refused('installation precondition changed')
        try:
            # Package Manager defaults to replacement even without adb's -r.
            output = device.run('install', '--no-incremental', '-R', '--user', '0', str(apk), timeout=120)
            if output.strip().splitlines() not in (
                ['Success'], ['Performing Streamed Install', 'Success'], ['Performing Push Install', 'Success'],
            ):
                raise Refused('Android did not confirm a new installation')
        except (Refused, OSError, sp.TimeoutExpired, KeyboardInterrupt):
            cleanup.append('installation-outcome-review-required')
            raise
        installed = True
        if device.installed_sha() != fingerprint:
            raise Refused('installed Android package fingerprint did not match')
        stage('claim-loopback-reverse')
        if device.run('reverse', '--list').strip():
            raise Refused('device reverse rules changed')
        try:
            device.run('reverse', '--no-rebind', FORWARD, FORWARD)
        except (Refused, OSError, sp.TimeoutExpired, KeyboardInterrupt):
            cleanup.append('reverse-outcome-review-required')
            raise
        reverse = True
        journey = Journey(device, stage)
        with site(network, tls, context, True):
            device.check_offline()
            device.start()
            journey.diagnostic()
        with site(network, tls, context, False) as password:
            stage('seed-temporary-project-and-task')
            device.check_offline()
            if device.installed_sha() != fingerprint:
                raise Refused('installed APK changed before sign-in')
            seed(network, context, password)
            device.shell('am', 'force-stop', PACKAGE)
            device.start()
            journey.application(password)
            del password
        stage('complete')
    finally:
        if reverse:
            try:
                rows = device.run('reverse', '--list').splitlines()
                if len(rows) != 1 or rows[0].split()[-2:] != [FORWARD, FORWARD]:
                    raise Refused('owned reverse rule cannot be verified')
                device.run('reverse', '--remove', FORWARD)
                cleanup.append('reverse-removed')
            except (Refused, OSError, sp.TimeoutExpired):
                cleanup.append('reverse-review-required')
        if installed:
            try:
                device.check_owner()
                if device.installed_sha() != fingerprint:
                    raise Refused('installed APK changed before cleanup')
                if device.run('uninstall', PACKAGE, timeout=60).strip() != 'Success' or device.package():
                    raise Refused('Android did not confirm cleanup of the temporary APK')
                cleanup.append('temporary-apk-removed')
            except (Refused, OSError, sp.TimeoutExpired):
                cleanup.append('temporary-apk-review-required')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--authorized-clean-device', action='store_true', required=True)
    parser.add_argument('--serial-file', type=Path, required=True)
    parser.add_argument('--apk-sha256', required=True)
    parser.add_argument('--variant', choices=('arm64', 'x86_64'), required=True)
    args = parser.parse_args()
    stages = []
    cleanup = []
    result = {'status': 'failed', 'stages': stages, 'cleanup': cleanup}
    try:
        os.umask(0o077)
        if not __debug__:
            raise Refused('safety assertions must be enabled')
        if not re.fullmatch(r'[a-f0-9]{64}', args.apk_sha256):
            raise Refused('expected a lowercase SHA-256 of the authorized debug APK')
        serial = private_file(args.serial_file)
        if not re.fullmatch(r'[A-Za-z0-9._-]{3,100}', serial):
            raise Refused('explicitly authorized serial file is invalid')
        from restore import verify_lab
        verify_lab()
        lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
        device_lab = (lab / 'device-lab').resolve(strict=True)
        tls = (device_lab / 'webview').resolve(strict=True)
        if device_lab.parent != lab or tls.parent != device_lab:
            raise Refused('unexpected Android lab directories')
        apk = tls / ('ephemeral-x86_64-debug.apk' if args.variant == 'x86_64' else 'ephemeral-debug.apk')
        authority = tls / 'test-ca.crt'
        ctx = ssl.create_default_context(cafile=str(authority))
        sdk = Path(os.environ['ANDROID_HOME']).resolve(strict=True)
        abi = verify_apk(apk, authority, args.apk_sha256, sdk)
        serial_lock = device_lab / 'android-device.lock'
        with os.fdopen(os.open(serial_lock, os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600), 'wb') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            network = LabNetwork(device_lab, sdk / 'platform-tools/adb')
            device = Device(network.adb, serial)
            result['device'] = device.preflight(abi)
            workflow(device, apk, args.apk_sha256, network, tls, ctx, stages.append, cleanup)
            if cleanup != ['reverse-removed', 'temporary-apk-removed']:
                raise Refused('device cleanup requires manual verification')
        result['status'] = 'passed'
    except Refused as error:
        result['reason'] = str(error)
    except (Exception, KeyboardInterrupt):
        result['reason'] = 'isolated tooling failed or was interrupted; inspect the last stage'
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result['status'] == 'passed' else 1


if __name__ == '__main__':
    def interrupt(_sig, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    raise SystemExit(main())
