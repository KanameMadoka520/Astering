"""Summarize paired Chromium runs without dropping a failed or incomplete pair."""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path
from statistics import median


def p95(items):
    return sorted(items)[math.ceil(.95 * len(items)) - 1]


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
                for key in ['queue', 'primary', 'full'] + (['text'] if action != 'close' else []):
                    value = sample[key]
                    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                        raise ValueError(f'Missing {key} timing on {action}')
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


def summary(paths):
    if not paths or len(paths) % 2:
        raise ValueError('Supply before, after file pairs')
    pairs = defaultdict(lambda: [[], []])
    for i in range(0, len(paths), 2):
        before, after = map(validate, paths[i:i + 2])
        if list(map(identity, before)) != list(map(identity, after)):
            raise ValueError('Mismatched browser, profile or sample count')
        for a, b in zip(before, after):
            series = pairs[identity(a)]
            series[0].append(a)
            series[1].append(b)
    for desc, pair in pairs.items():
        print('Chromium, CSS px, CPU, touch, throttle, repeats, SW disabled, previous tasks, stations, next tasks', desc)
        for label, series in zip(['before', 'after'], pair):
            print(label, 'cold', [v['load'] for v in series],
                  'initial JS (encoded B)', [v['initial']['js'] for v in series],
                  'later JS (encoded B)', [v['fields']['js'] for v in series])
            if desc[4]:
                print('warm', [v['warm']['ms'] for v in series],
                      'warm JS downloads', [v['warm']['js'] for v in series])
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


if __name__ == '__main__':
    summary(sys.argv[1:])
