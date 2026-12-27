"""Summarize paired Chromium workbench -> catalog runs from web/tests/entries.mjs."""
from collections import defaultdict
import json
from pathlib import Path
from statistics import median
import sys

from response import p95


def read(path):
    groups = {}
    for line in Path(path).read_text().splitlines():
        sample = json.loads(line)
        if sample["kind"] != "home":
            continue
        timings = sample["switches"]
        counts = {event["records"] for event in timings}
        if len(counts) != 1 or min(counts) <= 36:
            raise ValueError("Missing or changing inventory size")
        key = sample["version"], sample["width"], sample["cpu"], min(counts), len(timings)
        if key in groups:
            raise ValueError("Duplicate viewport in a single run")
        values = [event["paint"] for event in timings]
        if not all(type(v) is int and v > 0 for v in values):
            raise ValueError("Missing Element Timing observation")
        groups[key] = values
    if not groups:
        raise ValueError("Missing workbench measurements")
    return groups


def summarize(paths):
    if not paths or len(paths) % 2:
        raise ValueError("Pass pairs: before.log after.log [before.log after.log ...]")
    if len({Path(p).resolve() for p in paths}) != len(paths):
        raise ValueError("Do not reuse a sample")
    groups = defaultdict(lambda: [[], []])
    baseline = None
    for i, path in enumerate(paths):
        run = read(path)
        if baseline is not None and run.keys() != baseline:
            raise ValueError("Benchmark configuration differs")
        baseline = run.keys()
        for key, values in run.items():
            groups[key][i % 2].extend(values)
    for (version, width, cpu, records, _), pair in sorted(groups.items()):
        print(version, width, "CPU", cpu, "records", records)
        for label, sequence in zip(("before", "after"), pair):
            print(label, "n", len(sequence), "median", median(sequence),
                  "p95", p95(sequence) if len(sequence) >= 20 else "n/a")


if __name__ == "__main__":
    summarize(sys.argv[1:])
