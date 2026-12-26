"""Run a bounded read/write workload on one inspected, isolated Docker candidate."""
import json
import math
import os
import signal
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from ipaddress import ip_address
from pathlib import Path
from sys import argv
from threading import Event, local
from urllib.parse import urlparse

import requests

origin = os.environ['PREVIEW_ORIGIN']
host = urlparse(origin)
if not (host.scheme == 'http' and host.port == 3456 and ip_address(host.hostname).is_private
        and origin == f'http://{host.hostname}:3456' and os.environ.get('PREVIEW_IMAGE')
        in ('astering3-preview:local-debug', 'astering3-preview:local-release')):
    raise ValueError('This test requires the private Compose service.')
duration = int(os.environ.get('PREVIEW_SOAK_MINUTES', '1440')) * 60
if not 60 <= duration <= 72 * 3600:
    raise ValueError('Duration must be between 1 minute and 72 hours')
directory = Path(argv[1]) / ('soak-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
directory.mkdir(mode=0o700)
proc = Path('/proc') / str(int(os.environ['PREVIEW_PID']))
birth = (proc / 'stat').read_text().split()[21]
stop = Event()
for signum in (signal.SIGINT, signal.SIGTERM):
    signal.signal(signum, lambda *_: stop.set())

thread = local()
latency = defaultdict(Counter)
counts = Counter()
failures = Counter()
started = time.monotonic()
stats = dict(build=os.environ['PREVIEW_BUILD'], requested_seconds=duration, profile=os.environ['PREVIEW_IMAGE'],
             counts=counts, failures=failures, started_utc=datetime.now(timezone.utc).isoformat())
sample_file = directory / 'resources.jsonl'


def resources():
    if (proc / 'stat').read_text().split()[21] != birth:
        raise RuntimeError('preview process replaced')
    rss = next(line for line in (proc / 'status').read_text().splitlines() if line.startswith('VmRSS:'))
    return {'rss_kib': int(rss.split()[1]), 'fds': len(list((proc / 'fd').iterdir()))}


def percentile(histogram, fraction):
    remaining = math.ceil(sum(histogram.values()) * fraction)
    for value, n in sorted(histogram.items()):
        remaining -= n
        if remaining <= 0:
            return value


def report(state):
    elapsed = round(time.monotonic() - started, 2)
    stats.update(state=state, elapsed_seconds=elapsed, p95_ms={k: percentile(h, .95) for k,h in latency.items()})
    if state != 'failed':
        sample = dict(elapsed=elapsed, requests=counts['requests'], **resources())
        with sample_file.open('a') as trace:
            trace.write(json.dumps(sample) + '\n')
        stats.setdefault('first', sample)
        stats['last'] = sample
        for field in ('rss_kib', 'fds'):
            stats['peak_' + field] = max(stats.get('peak_' + field, 0), sample[field])
    temporary = directory / '.report'
    temporary.write_text(json.dumps(stats, indent=2) + '\n')
    temporary.replace(directory / 'stats.json')


def request(method, path, body=None, raw=False):
    if not hasattr(thread, 'session'):
        thread.session = requests.Session()
        thread.session.trust_env = False
    headers = {'Authorization': 'Bearer ' + token} if token else {}
    before = time.monotonic()
    response = thread.session.request(method, origin + path, headers=headers, json=body,
                                      timeout=(2, 8), allow_redirects=False)
    if response.status_code != 200:
        raise RuntimeError(method + ' ' + path + ' HTTP ' + str(response.status_code))
    value = response.content if raw else response.json()
    return value, math.ceil((time.monotonic() - before) * 1000)


def record(label, pair):
    value, ms = pair
    latency[label][ms] += 1
    counts[label] += 1
    counts['requests'] += 1
    return value


def call(label, method, path, data=None, raw=False):
    return record(label, request(method, path, data, raw))


def require(condition):
    if not condition:
        raise RuntimeError('preview data mismatch')


def exercise():
    global token
    login = dict(username='preview', password=os.environ.pop('PREVIEW_LOGIN'))
    token = call('login', 'POST', '/api/v2/login', login)['token']
    require(call('account', 'GET', '/api/v2/user')['username'] == 'preview')
    project = next(x for x in call('legacy', 'GET', '/api/v1/projects') if x['id'] > 0)
    listing = f"/api/v2/projects/{project['id']}/tasks"
    tasks = call('list', 'GET', listing)['items']
    task = next(x for x in tasks if x['title'] == 'Container verification')
    card = '/tasks/' + str(task['id'])
    links = call('legacy', 'GET', '/api/v1' + card + '/attachments')
    binary = f"/api/v2/drive/files/{links[0]['file']['id']}/download"
    expected = b'Persistent file across process and container changes.\n'
    groups = [
        [('legacy','/api/v1'+card), ('list',listing), ('project','/api/v2/projects')],
        [('notes','/api/v2/notes'), ('drive','/api/v2/drive/files'), ('file',binary)],
        [('history','/api/v2/ai/conversations'), ('notifications','/api/v2/notifications'),
         ('automations','/api/v2/ai/automations')],
        [('health','/health'), ('tasks','/api/v2/tasks'), ('account','/api/v2/user')],
    ]
    report('running')
    renew_at = write_at = time.monotonic()
    with ThreadPoolExecutor(max_workers=3) as pool:
        while not stop.is_set() and time.monotonic() - started < duration:
            tick = time.monotonic()
            resources()
            if tick >= renew_at:
                token = call('renew', 'POST', '/api/v2/user/token/refresh', {})['token']
                renew_at = tick + 300
            if tick >= write_at:
                expected_text = 'preview ' + str(time.time_ns())
                body = [dict(op='replace',path='/description',value=expected_text)]
                current = call('write','PATCH','/api/v2'+card,body)
                require(current['description'] == expected_text)
                require(call('readback','GET','/api/v1'+card)['description'] == expected_text)
                write_at = tick + 60
                report('running')
            group = groups[counts['cycles'] % len(groups)]
            jobs = [(label,pool.submit(request, 'GET', path, None, label=='file')) for label,path in group]
            for label,job in jobs:
                value = record(label, job.result())
                if label == 'file':
                    require(value == expected)
                elif label == 'legacy':
                    require(value['title'] == 'Container verification')
                elif label == 'health':
                    require(value['status'] == 'OK')
            counts['cycles'] += 1
            stop.wait(max(0, min(started + duration, tick + 5) - time.monotonic()))


token = ''
try:
    try:
        exercise()
    finally:
        if token:
            call('logout','POST','/api/v2/logout',{},raw=True)
except BaseException as exc:
    failures[type(exc).__name__] += 1
    report('failed')
    raise
report('interrupted' if stop.is_set() else 'finished')
print(json.dumps(stats))
if stop.is_set():
    raise SystemExit(1)
