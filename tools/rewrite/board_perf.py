"""Compare board bundles on a read-only browser journey through an isolated ATLAS clone."""

import argparse
from contextlib import ExitStack
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import monotonic

from restore import ROOT, candidate_binary, database, dump, new, out, psql, restore, verify_lab


def pressure_log(path, stop):
    start = monotonic()
    with path.open('w') as stream:
        while not stop.is_set():
            pressure = Path('/proc/pressure/cpu').read_text().splitlines()[0]
            print(f'{monotonic() - start:.2f} {pressure}', file=stream, flush=True)
            stop.wait(1)


def measures(args, builds, urls, output, env, db):
    response = (ROOT / 'tools/rewrite/board/response.mjs').read_bytes()
    for turn, name in enumerate(builds, start=1):
        prefix = output / f'{turn}-{name}'
        options = dict(env, LAB_ORIGIN=urls[name], LAB_LOGIN=os.environ['LAB_LOGIN'], BOARD_ISOLATED_CLONE=db,
                       FOCUS='slow' if args.slow else 'all', WIDTHS=args.widths, PASSES=str(args.passes),
                       BOARD_PHASES='1', BOARD_REENTER='1' if args.slow or args.reenter else '0',
                       MEASURE_WITHOUT_SERVICE_WORKER='1',
                       STATION_TAPS=str(args.stations), NEXT_TASKS='2' if args.round_trip else '0',
                       ROUND_TRIP='1' if args.round_trip else '0')
        stop = Event()
        monitor = Thread(target=pressure_log, args=(prefix.with_suffix('.pressure'), stop))
        monitor.start()
        code = 124
        try:
            with prefix.with_suffix('.log').open('w') as stdout, prefix.with_suffix('.stderr').open('w') as stderr:
                result = subprocess.run(['node', '--input-type=module'], cwd=ROOT / 'web', env=options,
                                        input=response, timeout=270, stdout=stdout, stderr=stderr)
                code = result.returncode
        finally:
            stop.set()
            monitor.join()
            prefix.with_suffix('.exit').write_text(f'{code}\n')
        if code:
            raise SystemExit(f'Sample {turn} failed ({code}). See its log and stderr.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('flow', 'trace', 'measure', 'shortcuts'))
    parser.add_argument('output', type=Path)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path, nargs='?')
    parser.add_argument('--slow', action='store_true')
    parser.add_argument('--reenter', action='store_true', help='include a measured reload and first detail without network throttling')
    parser.add_argument('--shared-observer', action='store_true', help='require both flow builds to use one lane observer')
    parser.add_argument('--round-trip', action='store_true')
    parser.add_argument('--stations', type=int, default=20)
    parser.add_argument('--passes', type=int, default=10)
    parser.add_argument('--widths', choices=('390', '1366', '390,1366'), default='390,1366')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    assert output != lab and output.is_relative_to(lab)
    entries = {'a': args.before.resolve(strict=True)}
    if args.after:
        entries['b'] = args.after.resolve(strict=True)
        assert entries['a'] != entries['b']
    if args.mode == 'measure':
        assert args.after and 2 <= args.passes <= 60 and 0 <= args.stations <= 100
    output.mkdir(mode=0o700, exist_ok=False)
    print('Rust', sha256(candidate_binary().read_bytes()).hexdigest(), flush=True)
    for name, web in entries.items():
        assert web.is_relative_to(lab)
        print('Web', name, sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith(('LAB_', 'ASTERING_', 'DATABASE_'))}
    with TemporaryDirectory() as work, database('a') as db, ExitStack() as stack:
        root = Path(work)
        archived = root / 'reference.dump'
        restore(db, archived, dump('reference', archived))
        assert out(*psql, db, '-c', "select count(*) from tasks t join projects p on p.id=t.project_id where p.identifier='ATLAS'") == '10000'
        files = root / 'files'
        files.mkdir()
        urls = {name: stack.enter_context(new(db, files, web_root=web)).removesuffix('/api') for name, web in entries.items()}
        builds = ['a', 'b', 'b', 'a'] if args.after else ['a']
        if args.mode == 'measure':
            measures(args, builds, urls, output, env, db)
        elif args.mode == 'shortcuts':
            for url in urls.values():
                subprocess.run(['node', 'tests/board-detail-shortcuts.mjs'], cwd=ROOT / 'web', env=env,
                               input=json.dumps(dict(base=url, password=os.environ['LAB_LOGIN'])),
                               text=True, timeout=120, check=True)
        else:
            test = 'board-detail-cpu.mjs' if args.mode == 'trace' else 'board-parity-performance.mjs'
            options = dict(builds=list(entries) if args.mode == 'flow' else builds, urls=urls, folder=str(output),
                           password=os.environ['LAB_LOGIN'], trace=True, slow=args.slow, worker=False, rounds=2,
                           widths=[int(width) for width in args.widths.split(',')], sharedObserver=args.shared_observer)
            subprocess.run(['node', 'tests/' + test], cwd=ROOT / 'web', env=env, input=json.dumps(options),
                           text=True, timeout=360, check=True)


if __name__ == '__main__':
    main()
