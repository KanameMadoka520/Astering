"""Summarize clean navigation pairs; report interrupted attempts separately."""
from collections import Counter, defaultdict
import json
from pathlib import Path
from statistics import median
import sys


def summarize(path):
    groups = defaultdict(list)
    attempts = Counter()
    for line in path.read_text().splitlines():
        if not line.startswith('{'):
            raise ValueError(f'Unexpected or incomplete evidence in {path.name}')
        point = json.loads(line)
        if 'interruptions' in point:
            attempts[point['width']] += 1
            continue
        if point['blocked'] or len(point['boardData']) != 1:
            raise ValueError('Expected one successful read per board')
        point['directory'] = max(end for _, end in point['projectList']) - min(
            start for start, _ in point['projectList']
        )
        groups[point['width'], point['phase']].append(point)
    if not groups:
        raise ValueError('No complete samples')
    for (width, phase), series in groups.items():
        other = 'cold' if phase == 'warm' else 'warm'
        if len(series) != len(groups.get((width, other), [])):
            raise ValueError('Expected paired cold and warm runs')
        fields = ['card', 'paint', 'directory', 'js', 'css', 'jsBytes', 'assetBytes']
        values = {key: median(point[key] for point in series) for key in fields}
        print(path.name, width, phase, len(series), 'pairs', attempts[width],
              'interrupted', json.dumps(values))


if __name__ == '__main__':
    for argument in sys.argv[1:]:
        summarize(Path(argument))
