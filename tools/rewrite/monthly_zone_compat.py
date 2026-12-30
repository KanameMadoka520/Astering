"""Compare .81 and Rust monthly completion in two configured service timezones.

Run against the existing synthetic lab with a prebuilt Rust profile:
    flock "$ASTERING_LAB_DIR/rehearsal.lock" tools/rewrite/lab run \
        python3 -Bu tools/rewrite/monthly_zone_compat.py
"""

from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
import os
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from zoneinfo import ZoneInfo

import requests

from restore import candidate_binary, compose, created, database, dump, lab, out, restore, verify_lab

DATE_FIELDS = ('start_date', 'end_date', 'due_date')
FIELDS = (*DATE_FIELDS, 'absolute_reminder', 'start_reminder')
SETTINGS = '/user/settings/general'

# All instants are UTC. The last column of each case independently specifies
# .81's result, including Go's choice for nonexistent and repeated wall times.
CASES = {
    'UTC': (
        ('UTC month-end control',
         ('2028-01-31T14:00Z', '2028-01-31T15:00Z', '2028-01-31T17:00Z',
          '2028-01-31T13:30Z', '2028-01-31T13:50Z'),
         ('2028-02-29T14:00Z', '2028-02-29T15:00Z', '2028-02-29T17:00Z',
          '2028-02-29T13:30Z', '2028-02-29T13:50Z')),
    ),
    'Asia/Shanghai': (
        ('leap month after local January 31',
         ('2028-01-30T16:30Z', '2028-01-30T18:30Z', '2028-01-30T22:00Z',
          '2028-01-30T16:10Z', '2028-01-30T16:20Z'),
         ('2028-02-28T16:30Z', '2028-02-28T18:30Z', '2028-02-28T22:00Z',
          '2028-02-28T16:10Z', '2028-02-28T16:20Z')),
    ),
    'America/New_York': (
        ('winter-to-summer wall clock',
         ('2027-02-28T14:00Z', '2027-02-28T15:00Z', '2027-02-28T17:00Z',
          '2027-02-28T13:30Z', '2027-02-28T13:50Z'),
         ('2027-03-28T13:00Z', '2027-03-28T14:00Z', '2027-03-28T16:00Z',
          '2027-03-28T12:30Z', '2027-03-28T12:50Z')),
        ('spring gap uses Go wall-time resolution',
         ('2027-02-14T07:30Z', '2027-02-14T09:30Z', '2027-02-14T09:45Z',
          '2027-02-14T07:15Z', '2027-02-14T07:20Z'),
         ('2027-03-14T06:30Z', '2027-03-14T08:30Z', '2027-03-14T08:45Z',
          '2027-03-14T06:15Z', '2027-03-14T06:20Z')),
        ('autumn overlap chooses the first 01:30 and keeps elapsed duration',
         ('2027-10-07T05:30Z', '2027-10-07T07:30Z', '2027-10-07T07:00Z',
          '2027-10-07T06:45Z', '2027-10-07T05:20Z'),
         ('2027-11-07T05:30Z', '2027-11-07T07:30Z', '2027-11-07T08:00Z',
          '2027-11-07T07:45Z', '2027-11-07T05:20Z')),
    ),
}


def wait_until_ready(base, alive):
    with requests.Session() as session:
        session.trust_env = False
        for _ in range(35):
            if not alive():
                raise RuntimeError('Disposable application exited before health check')
            try:
                response = session.get(base + '/v2/health', timeout=0.5, allow_redirects=False)
                if response.status_code == 200:
                    return
            except (requests.ConnectionError, requests.Timeout):
                pass
            time.sleep(0.1)
    raise RuntimeError('Disposable application failed readiness')


@contextmanager
def go(db, service_zone):
    assert db in created
    container = out(*compose, 'run', '--name', db + '-monthly', '--pull', 'never', '--no-deps', '-d',
                    '-e', f'ASTERING_DATABASE_DATABASE={db}',
                    '-e', f'ASTERING_SERVICE_TIMEZONE={service_zone}',
                    '-e', 'ASTERING_SERVICE_ENABLEEMAILREMINDERS=false', 'baseline')
    try:
        image = out('docker', 'inspect', '-f', '{{.Config.Image}}', container)
        assert image == 'astering:v2.7.1-aster.81', image
        base = f'http://{lab["address"](container)}:3456/api'
        wait_until_ready(base, lambda: out('docker', 'inspect', '-f', '{{.State.Running}}', container) == 'true')
        yield base
    finally:
        sp.run(['docker', 'rm', '-f', container], check=True, stdout=sp.DEVNULL)


@contextmanager
def rust(db, folder, service_zone):
    assert db in created
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        address = f'127.0.0.1:{sock.getsockname()[1]}'
    env = {
        'DATABASE_URL': f'postgres://lab:{os.environ["LAB_PASSWORD"]}@{os.environ["LAB_PG"]}:5432/{db}',
        'ASTERING_SERVICE_SECRET': os.environ['LAB_SECRET'],
        'ASTERING_SERVICE_INTERFACE': address,
        'ASTERING_SERVICE_PUBLICURL': lab['ORIGIN'] + '/',
        'ASTERING_SERVICE_TIMEZONE': service_zone,
        'ASTERING_FILES_BASEPATH': str(folder),
    }
    proc = sp.Popen([candidate_binary()], cwd=folder, env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        base = f'http://{address}/api'
        wait_until_ready(base, lambda: proc.poll() is None)
        yield base
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except sp.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


@contextmanager
def client(base):
    with requests.Session() as session:
        session.trust_env = False
        session.headers['Origin'] = lab['ORIGIN']

        def request(path, method='GET', body=None, code=200):
            headers = {'Content-Type': 'application/merge-patch+json'} if method == 'PATCH' else {}
            response = session.request(method, base + '/v2' + path, json=body, timeout=12,
                                       allow_redirects=False, headers=headers)
            if response.status_code != code:
                raise AssertionError((method, path, code, response.status_code))
            return response.json()

        auth = request('/login', 'POST', {'username': 'mapper', 'password': os.environ['LAB_LOGIN']})
        session.headers['Authorization'] = 'Bearer ' + auth['token']
        yield request


def stamp(value):
    return datetime.fromisoformat(value).astimezone(timezone.utc)


def read_instants(task):
    reminders = {(r['relative_to'], r['relative_period']): r['reminder'] for r in task['reminders']}
    assert len(task['reminders']) == len(reminders) == 2
    return tuple(task[field] for field in DATE_FIELDS) + (reminders[('', 0)], reminders[('start_date', -600)])


def seed(request, cases):
    request(SETTINGS, 'PATCH', {'timezone': 'UTC'})
    project = request('/projects', 'POST', {'title': 'Monthly repeat fixture'}, code=201)['id']
    tasks = []
    for title, source, expected in cases:
        source = tuple(map(stamp, source))
        serialized = [value.isoformat() for value in source]
        body = {'title': title, 'repeat_mode': 1, **dict(zip(DATE_FIELDS, serialized[:3], strict=True)),
                'reminders': [
                    {'reminder': serialized[3], 'relative_period': 0, 'relative_to': ''},
                    {'relative_period': -600, 'relative_to': 'start_date'},
                ]}
        task = request(f'/projects/{project}/tasks', 'POST', body, code=201)
        tasks.append((task['id'], title, source, tuple(map(stamp, expected))))
    return tasks


def complete(request, tasks, zone, implementation):
    assert request('/user')['settings']['timezone'] == 'UTC'
    results = []
    for task_id, title, source, expected in tasks:
        path = f'/tasks/{task_id}'
        before = request(path)
        assert before['done'] is False and before['repeat_mode'] == 1
        raw = read_instants(before)
        assert tuple(map(stamp, raw)) == source, (zone, title, implementation, raw)
        if implementation == '.81':
            local_offsets = tuple(at.astimezone(ZoneInfo(zone)).utcoffset() for at in source)
            assert tuple(datetime.fromisoformat(at).utcoffset() for at in raw) == local_offsets, (zone, title, raw)
        request(path, 'PATCH', {'done': True})
        after = request(path)
        assert after['done'] is False and after['repeat_mode'] == 1
        assert after['done_at'] and not after['done_at'].startswith('0001-01-01')
        actual = tuple(map(stamp, read_instants(after)))
        assert actual[1] - actual[0] == source[1] - source[0], (zone, title, 'duration')
        assert (actual[0] - actual[4]).total_seconds() == 600, (zone, title, 'relative reminder')
        if implementation == '.81':
            assert actual == expected, (zone, title, '.81 baseline changed', actual)
        results.append(actual)
    return results


def run_zone(folder, reference, reference_digest, zone, cases):
    with database('a') as old_db, database('b') as new_db:
        restore(old_db, reference, reference_digest, analyze=False)
        with go(old_db, zone) as base, client(base) as request:
            tasks = seed(request, cases)
            snapshot = folder / 'before.dump'
            restore(new_db, snapshot, dump(old_db, snapshot), analyze=False)
            snapshot.unlink()
            baseline = complete(request, tasks, zone, '.81')
        files = folder / zone.split('/')[-1]
        files.mkdir()
        with rust(new_db, files, zone) as base, client(base) as request:
            candidate = complete(request, tasks, zone, 'Rust')
    return [(title, old, new) for (_, title, _, _), old, new in zip(tasks, baseline, candidate, strict=True)]


def main():
    os.umask(0o077)
    verify_lab()
    if not candidate_binary().is_file():
        raise SystemExit('Specify an existing Rust build with ASTERING_TEST_PROFILE')
    failures = 0
    with TemporaryDirectory(prefix='astering-monthly-zone-') as name:
        folder = Path(name)
        reference = folder / 'reference.dump'
        digest = dump('reference', reference)
        for zone, cases in CASES.items():
            for title, old, new in run_zone(folder, reference, digest, zone, cases):
                if old == new:
                    print(f'PASS {zone} — {title}', flush=True)
                    continue
                failures += 1
                print(f'FAIL {zone} — {title}', flush=True)
                for field, a, b in zip(FIELDS, old, new, strict=True):
                    if a != b:
                        print(f'  {field}: .81={a.isoformat()} Rust={b.isoformat()}', flush=True)
    if failures:
        raise SystemExit(f'{failures} monthly completion cases differ from .81')


if __name__ == '__main__':
    main()
