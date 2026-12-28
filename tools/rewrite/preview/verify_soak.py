"""Reconcile the process exit, the saved workload counters and all resource samples."""
import argparse
import json
from pathlib import Path
import re


def require(value, message):
    if not value:
        raise ValueError(message)


def verify(directory, exit_file, minutes, image):
    require(1 <= minutes <= 4320, "Invalid duration")
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", image), "Invalid image digest")
    stats = json.loads((directory / 'stats.json').read_text())
    require(stats['profile'] == 'astering3-preview:local-release', "Expected an optimized image")
    require(stats['build'] == image, "Unexpected image")
    require(stats['requested_seconds'] == 60 * minutes, "Requested duration changed")
    require(stats['elapsed_seconds'] >= 60 * minutes, "Run too short")
    require(stats['state'] == 'finished' and not stats['failures'], "Unsuccessful load run")
    counts = stats['counts']
    cycles = counts['cycles']
    # One group of three every five seconds. The first cycle includes
    # a write and session renewal. A stalled worker must not pass on time alone.
    require(0.98 * minutes * 12 <= cycles <= minutes * 12, "Insufficient cycle rate")
    require(0.98 * minutes <= counts['write'] <= minutes, "Missing update")
    require(0.98 * minutes / 5 <= counts['renew'] <= (minutes + 4) // 5, "Missing renewal")
    expected = dict(login=1, logout=1, renew=counts['renew'], write=counts['write'],
                    readback=counts['write'])
    for offset, batch in enumerate((('legacy', 'list', 'project'), ('notes', 'drive', 'file'),
                                    ('history', 'notifications', 'automations'), ('health', 'tasks', 'account'))):
        for label in batch:
            initial = {'account': 1, 'legacy': 2, 'list': 1}.get(label, 0)
            expected[label] = initial + (cycles + 3 - offset) // 4
    require(all(stats['p95_ms'][label] > 0 for label, n in expected.items() if n), "Missing latency")
    expected.update(cycles=cycles, requests=sum(expected.values()))
    require(counts == expected, "Request counters do not reconcile")

    samples = [json.loads(line) for line in (directory / 'resources.jsonl').read_text().splitlines()]
    require(len(samples) == counts['write'] + 2, "Resource sample count mismatch")
    require(stats['first'] == samples[0] and stats['last'] == samples[-1], "Sample boundary mismatch")
    require(samples[-1]['requests'] == counts['requests'], "Last sample does not include logout")
    require(samples[-1]['elapsed'] == stats['elapsed_seconds'], "Elapsed time mismatch")
    for a, b in zip(samples, samples[1:]):
        require(0 <= b['elapsed'] - a['elapsed'] <= 90 and b['requests'] > a['requests'],
                "Non-monotone or discontinuous samples")
    for key in ('rss_kib', 'fds'):
        values = [sample[key] for sample in samples]
        require(min(values) > 0 and max(values) == stats[f'peak_{key}'], f"Invalid {key} range")
    require(exit_file.read_text().strip() == '0', "Wrapper failed after recording workload")
    print(f"PASS {minutes} min, {cycles} cycles, {counts['requests']} requests, {len(samples)} samples")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('exit_file', type=Path)
    parser.add_argument('--minutes', type=int, required=True)
    parser.add_argument('--image', required=True)
    args = parser.parse_args()
    verify(**vars(args))
