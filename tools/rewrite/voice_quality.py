"""Measure built-in ASR and verify exact homophone collisions in a disposable browser session."""
from argparse import ArgumentParser
from base64 import b64encode
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from browser_env import browser_env
from restore import ROOT, candidate_binary, database, dump, new, restore, verify_lab
from roundtrip import clients
from voice_bilingual import generate
from voice_corpus import clean, distance, worker

SAMPLES = (
    ('name', '陈欣会议纪要', '去看陈欣会议纪要这篇笔记'),
    ('mix', 'Space Flight', '查看 Space Flight 这篇笔记'),
    ('control', '笔记', '请打开笔记列表'),
    ('name', '萧敏交接单', '打开笔记萧敏交接单'),
    ('mix', 'Silver River', '打开笔记 Silver River'),
    ('negative', '', 'Do not open my notes'),
    ('negative', '', '我还没有决定要不要打开笔记'),
    ('write', '', '删除全部任务'),
)


def sha(path):
    with path.open('rb') as file:
        return file_digest(file, 'sha256').hexdigest()


def decode(base, clips):
    _, owner, *_ = clients(base)
    output = []
    for engine in ('balanced', 'clear'):
        for (category, target, reference), audio in zip(SAMPLES, clips, strict=True):
            result = owner.post(base + '/v2/ai/navigation/transcribe',
                                json={'source': 'local', 'site_engine': engine, 'audio': audio},
                                timeout=12)
            assert result.status_code == 200, (engine, category, result.status_code)
            words = result.json()['text']
            expected, actual = clean(reference), clean(words)
            output.append({'engine': engine, 'category': category, 'target': target,
                           'reference': reference, 'decoded': words, 'exact': expected == actual,
                           'edits': distance(expected, actual), 'characters': len(expected)})
    return output


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('decode', 'baseline', 'confirm'))
    parser.add_argument('web', type=Path)
    parser.add_argument('out', type=Path)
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
    clips = list(generate(lab / 'asr-eval', SAMPLES, repeatable=True))
    evidence = {'mode': args.mode, 'fixture_sha256': [sha256(audio).hexdigest() for audio in clips],
                'binary_sha256': sha(candidate_binary()),
                'manifest_sha256': sha(web / '.vite/manifest.json')}
    (args.out / 'build.json').write_text(json.dumps(evidence, indent=2))
    clips = [b64encode(audio).decode() for audio in clips]

    with TemporaryDirectory(prefix='astering-voice-quality-') as name, database('a') as db:
        root = Path(name)
        files = root / 'files'
        files.mkdir()
        archive = root / 'reference.dump'
        restore(db, archive, dump('reference', archive))
        with worker(root / 'run') as sock, new(db, files, web_root=web, navigation_socket=sock) as base:
            if args.mode == 'decode':
                rows = decode(base, clips)
                (args.out / 'decode.json').write_text(json.dumps(rows, ensure_ascii=False, indent=2))
                print('Decoded', len(rows), 'requests on the isolated recognizer', flush=True)
                return
            config = {'base': base.removesuffix('/api'), 'password': os.environ['LAB_LOGIN'],
                      'clips': clips, 'mode': args.mode, 'out': str(args.out.resolve())}
            sp.run(['node', 'tests/voice-quality.mjs'], input=json.dumps(config), text=True, cwd=ROOT / 'web',
                   env=browser_env(lab, 'chromium'), timeout=150, check=True)


if __name__ == '__main__':
    main()
