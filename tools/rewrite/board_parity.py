"""Run isolated board interaction or paired drag measurements on a copied lab database."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from restore import ROOT, candidate_binary, database, dump, new, restore, session, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('case', choices=('drag', 'flows', 'touch'))
    parser.add_argument('output', type=Path)
    parser.add_argument('web', type=Path, nargs='+')
    args = parser.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    builds = [path.resolve(strict=True) for path in args.web]
    assert output.is_relative_to(lab) and all(web.is_relative_to(lab) for web in builds)
    assert len(builds) == (4 if args.case == 'drag' else 1)
    if args.case == 'drag':
        assert builds[0] == builds[3] and builds[1] == builds[2] and builds[0] != builds[1]
    output.mkdir(mode=0o700, exist_ok=False)
    print('Rust', sha256(candidate_binary().read_bytes()).hexdigest())
    environment = {k: v for k, v in os.environ.items() if not k.startswith(('LAB_', 'ASTERING_', 'DATABASE_'))}
    with TemporaryDirectory() as work, database('a') as db:
        archived = Path(work) / 'reference.dump'
        restore(db, archived, dump('reference', archived))
        files = Path(work) / 'files'
        files.mkdir()
        for index, web in enumerate(builds):
            with new(db, files, web_root=web) as address:
                writer = session(address, 'mapper')
                if args.case == 'drag':
                    projects = writer('/projects?per_page=50').json()['items']
                    project = next(project for project in projects if project['identifier'] == 'ATLAS')
                else:
                    project = writer('/projects', body={'title': 'Board flow fixture'}, code=201).json()
                    writer(f"/projects/{project['id']}/users", body={'username': 'visitor', 'permission': 0}, code=201)
                folder = output / str(index + 1)
                folder.mkdir()
                print('Web', index + 1, sha256((web / '.vite/manifest.json').read_bytes()).hexdigest())
                params = dict(base=address.removesuffix('/api'), project=project['id'], folder=str(folder),
                              password=os.environ['LAB_LOGIN'])
                sp.run(['node', f'tests/board-parity-{args.case}.mjs'], cwd=ROOT / 'web', env=environment,
                       input=json.dumps(params), text=True, timeout=360, check=True)


if __name__ == '__main__':
    main()
