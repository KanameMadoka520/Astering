"""Reconcile libtest's skipped names with explicit, exit-checked integration runs."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re

TEST = re.compile(r'^test ([\w:]+) \.\.\. (.*)$')
SUMMARY = re.compile(r'^test result: ok\. (\d+) passed; 0 failed; (\d+) ignored; 0 measured; (\d+) filtered out;')
CRATE = re.compile(r'^\s*Running unittests src/lib\.rs \(.*?([\w]+)-[0-9a-f]{16}\)$')


def parse(text, workspace=False):
    """Support output emitted between the test name and the result by --nocapture."""
    current, passed, skipped = [], [], []
    crate = None
    suites = 0
    for line in text.splitlines():
        if workspace and (match := CRATE.match(line)):
            if current or crate:
                raise ValueError('incomplete crate results')
            crate = match[1]
        elif match := TEST.match(line):
            name, result = match.groups()
            if result.startswith('FAILED'):
                raise ValueError('failed test')
            if workspace and (not crate or (result != 'ok' and not result.startswith('ignored'))):
                raise ValueError('invalid workspace test output')
            current.append((crate, name, result.startswith('ignored')))
        elif line.startswith('test result:'):
            summary = SUMMARY.match(line)
            if not summary or (workspace and (not crate or int(summary[3]))):
                raise ValueError('unsuccessful or filtered workspace result')
            run = [(c, n) for c, n, ignored in current if not ignored]
            omit = [(c, n) for c, n, ignored in current if ignored]
            if (len(run), len(omit)) != (int(summary[1]), int(summary[2])) or len(set(current)) != len(current):
                raise ValueError('test names do not match result counts')
            passed.extend(run)
            skipped.extend(omit)
            suites += 1
            current.clear()
            crate = None
    if current or crate or not suites or not passed:
        raise ValueError('empty or partial results')
    return passed, skipped


def read(log, workspace=False):
    if log.suffix != '.log' or log.with_suffix('.exit').read_text().strip() != '0':
        raise ValueError('expected a .log and a successful .exit file')
    data = log.read_bytes()
    return parse(data.decode(), workspace), hashlib.sha256(data).hexdigest()


def reconcile(workspace, groups):
    (base, skipped), base_hash = read(workspace, workspace=True)
    names = Counter(n for _, n in base + skipped)
    if any(names[n] != 1 for _, n in skipped):
        raise ValueError('ambiguous ignored test across crates')
    evidence = {workspace.stem: base_hash}
    completed = {}
    missing = {n for _, n in skipped}
    for path in groups:
        (runs, _), digest = read(path)
        if path.stem in evidence or digest in evidence.values():
            raise ValueError('duplicate log')
        evidence[path.stem] = digest
        for _, name in runs:
            if name not in names:
                raise ValueError('test is absent from the workspace run')
            if name in missing:
                completed[name] = path.stem
                missing.remove(name)
    if missing:
        raise ValueError('unverified tests: ' + ', '.join(sorted(missing)))
    return {
        'ordinary': len(base), 'separate': len(completed),
        'evidence_sha256': evidence,
        'cases': [{'crate': crate, 'test': name, 'evidence': completed[name]}
                  for crate, name in sorted(skipped)],
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workspace', type=Path)
    parser.add_argument('logs', type=Path, nargs='+')
    args = parser.parse_args()
    print(json.dumps(reconcile(args.workspace, args.logs), indent=2))
