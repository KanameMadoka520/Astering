"""Rehearse the touch voice settings entry without requesting a microphone."""
from argparse import ArgumentParser
from hashlib import file_digest
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from browser_env import browser_env
from restore import ROOT, candidate_binary, database, dump, new, restore, verify_lab
from voice_corpus import worker


def sha(path):
    with path.open('rb') as file:
        return file_digest(file, 'sha256').hexdigest()


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('web', type=Path, help='frozen Vite build inside the isolated lab')
    parser.add_argument('out', type=Path, help='new evidence directory inside the isolated lab')
    args = parser.parse_args()
    os.umask(0o077)

    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    web = args.web.resolve(strict=True)
    if not web.is_relative_to(lab):
        parser.error('Use a frozen web build under the isolated lab directory')
    if not args.out.parent.resolve(strict=True).is_relative_to(lab):
        parser.error('Write evidence under the isolated lab directory')
    args.out.mkdir(mode=0o700)

    verify_lab()
    manifest = web / '.vite/manifest.json'
    panel = json.loads(manifest.read_text())['src/speech/Panel.svelte']
    assets = {'js': '/' + panel['file'], 'css': '/' + panel['css'][0]}
    evidence = {'manifest_sha256': sha(manifest), 'binary_sha256': sha(candidate_binary()),
                'profile': candidate_binary().parent.name, 'panel_assets': assets}
    (args.out / 'build.json').write_text(json.dumps(evidence, indent=2))
    test = Path(__file__).resolve().parents[2] / 'web/tests/voice-entry.mjs'

    with TemporaryDirectory(prefix='astering-voice-entry-') as name, database('a') as db:
        work = Path(name)
        files = work / 'files'
        files.mkdir()
        archive = work / 'reference.dump'
        restore(db, archive, dump('reference', archive))
        with worker(work / 'run') as sock, new(db, files, web_root=web, navigation_socket=sock) as base:
            config = {'base': base.removesuffix('/api'), 'password': os.environ['LAB_LOGIN'],
                      'out': str(args.out.resolve()), 'nodeRoot': str(ROOT / 'web'), **assets}
            sp.run(['node', str(test)], input=json.dumps(config), text=True, cwd=ROOT / 'web',
                   env=browser_env(lab, 'chromium'), timeout=100, check=True)


if __name__ == '__main__':
    main()
