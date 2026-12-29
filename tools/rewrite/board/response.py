"""Summarize paired Chromium runs without dropping a failed or incomplete pair."""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path
from statistics import median


def p95(items):
    return sorted(items)[math.ceil(.95 * len(items)) - 1]


def gesture(sample, title):
    if title and any(k in sample for k in ('revisit', 'requests', 'requestAt')):
        n = sample.get('requests')
        if type(sample.get('revisit')) is not bool or type(n) is not int or n < 0:
            raise ValueError('Missing task visit or request count')
        dispatch = sample.get('requestAt', 0)
        if (('requestAt' in sample) != (n > 0) or type(dispatch) not in (int, float)
                or not math.isfinite(dispatch)):
            raise ValueError('Missing or inconsistent task dispatch timing')
    for key in ['queue', 'primary', 'full'] + (['text'] if title else []):
        value = sample[key]
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise ValueError(f'Missing {key} timing')


def validate(path):
    runs = []
    for line in Path(path).read_text().splitlines():
        # Aborted attempts (including a changed network) must never be treated
        # as complete. Leave them available next to the measurement record.
        try:
            run = json.loads(line)
        except ValueError as exc:
            raise ValueError(f'Interrupted or invalid input in {path}') from exc
        size = len(run['open'])
        if size == 0 or len(run['close']) != size:
            raise ValueError('Missing gestures')
        if 'previous' in run and (not run['previous'] or len(run['previous']) != len(run.get('next', []))):
            raise ValueError('Missing return-trip gestures')
        for action in ['open', 'close'] + [name for name in ['next', 'previous'] if name in run]:
            for sample in run[action]:
                gesture(sample, action != 'close')
        warm = run.get('warm', {})
        if {'open', 'close'}.intersection(warm):
            if not run['slow'] or not {'open', 'close'}.issubset(warm):
                raise ValueError('Incomplete second visit')
            gesture(warm['open'], True)
            gesture(warm['close'], False)
            for phase in ('cold', 'warm', 'firstDetail', 'nextDetail'):
                name = 'board' if phase in ('cold', 'warm') else 'task'
                rows = run.get('phases', {}).get(phase, {}).get('rows', [])
                if sum(1 for row in rows if row[0] == name) != 1:
                    raise ValueError(f'Expected one {name} transfer during {phase}')
        if 'stations' in run:
            if not run['mobile'] or not 1 <= len(run['stations']) <= 100:
                raise ValueError('Station gestures require a mobile viewport and 1–100 samples')
            for sample in run['stations']:
                active, settled = sample['active'], sample['settled']
                valid = all(type(v) in (int, float) and math.isfinite(v) for v in (active, settled))
                if not valid or not 0 <= active <= settled:
                    raise ValueError('Incomplete station feedback or movement')
        runs.append(run)
    if not runs:
        raise ValueError('Empty sample')
    return runs


def identity(run):
    return (run['version'], run['width'], run['rate'], run['mobile'], run['slow'],
            len(run['open']), run.get('noWorker', False), len(run.get('previous', [])),
            len(run.get('stations', [])), len(run.get('next', [])))


def board_timing(run, phase):
    resources = run['phases'][phase]['rows']
    board, = [r for r in resources if r[0] == 'board']
    pages = sorted((r[1], r[3]) for r in resources if r[0] == 'projects')
    # Measure the union of concurrent requests. Do not count three parallel
    # pages three times or include idle time between pages.
    cursor = board[1]
    overlap = 0
    for start, end in pages:
        overlap += max(0, min(board[3], end) - max(cursor, start))
        cursor = max(cursor, end)
    active = max(board[3], max(end for _, end in pages))
    event = run['load'] if phase == 'cold' else run['warm']['ms']
    return board[1], overlap, event - active


def summary(paths):
    if not paths or len(paths) % 2:
        raise ValueError('Supply before, after file pairs')
    pairs = defaultdict(lambda: [[], []])
    for i in range(0, len(paths), 2):
        before, after = map(validate, paths[i:i + 2])
        if list(map(identity, before)) != list(map(identity, after)):
            raise ValueError('Mismatched browser, profile or sample count')
        for a, b in zip(before, after):
            visit = 'open' in a.get('warm', {})
            if ('open' in b.get('warm', {})) != visit:
                raise ValueError('Mismatched repeat visit')
            series = pairs[identity(a), visit]
            series[0].append(a)
            series[1].append(b)
    for (desc, visit), pair in pairs.items():
        print('Chromium, CSS px, CPU, touch, throttle, repeats, SW disabled, previous tasks, stations, next tasks, repeat visit', (*desc, visit))
        for label, series in zip(['before', 'after'], pair):
            print(label, 'cold', [v['load'] for v in series],
                  'initial JS (encoded B)', [v['initial']['js'] for v in series],
                  'later JS (encoded B)', [v['fields']['js'] for v in series])
            if desc[4]:
                print('warm', [v['warm']['ms'] for v in series],
                      'warm JS downloads', [v['warm']['js'] for v in series])
            if 'open' in series[0].get('warm', {}):
                for key in ('text', 'full'):
                    print('  after reload', key, [r['warm']['open'][key] for r in series])
                for name in ('cold', 'warm'):
                    print(' ', name, 'board request, overlap with directory, to first card after both',
                          [board_timing(r, name) for r in series])
                for name in ('firstDetail', 'nextDetail'):
                    def delay(run):
                        group = run['phases'][name]
                        task = next(row for row in group['rows'] if row[0] == 'task')
                        return task[1] - group['up'], task[3] - task[1]
                    print(' ', name, 'release-to-request, task transfer', [delay(r) for r in series])
            metrics = [('open', 'text'), ('open', 'primary'), ('open', 'full'), ('close', 'full')]
            if desc[-1]:
                metrics += [('next', 'text'), ('next', 'full')]
            if desc[-3]:
                metrics += [('previous', 'text'), ('previous', 'full')]
            if desc[-2]:
                metrics += [('stations', 'active'), ('stations', 'settled')]
            for action, metric in metrics:
                first = [r[action][0][metric] for r in series]
                values = [event[metric] for r in series for event in r[action]]
                print(' ', action, metric, 'first', first, 'n', len(values),
                      'median', round(median(values), 1),
                      'p95', p95(values) if len(values) >= 20 else 'n/a')
                # Keep the original aggregate. Separately show all but each
                # trial's first gesture, without discarding stalls or retries.
                repeated = [event[metric] for r in series for event in r[action][1:]]
                if repeated:
                    print('   subsequent', len(repeated), 'median', round(median(repeated), 1),
                          'p95', p95(repeated) if len(repeated) >= 20 else 'n/a')
                if action == 'open':
                    samples = [e for r in series for e in r[action]]
                    if not any('revisit' in e for e in samples):
                        continue  # Historical runs did not record this distinction.
                    if not all('revisit' in e for e in samples):
                        raise ValueError('Mixed task visit instrumentation within one series')
                    by_visit = defaultdict(list)
                    for event in samples:
                        key = ('revisit' if event['revisit'] else 'first visit',
                               'task GET' if event['requests'] else 'no task GET')
                        by_visit[key].append(event)
                    for (visit_kind, network), batch in sorted(by_visit.items()):
                        times = [e[metric] for e in batch]
                        print('   ', visit_kind, network, 'n', len(times), 'median', round(median(times), 1),
                              'p95', p95(times) if len(times) >= 20 else 'n/a')
                        if metric == 'full' and batch[0]['requests']:
                            print('      total requests', sum(e['requests'] for e in batch),
                                  'median dispatch', round(median(e['requestAt'] for e in batch), 1))


if __name__ == '__main__':
    summary(sys.argv[1:])
