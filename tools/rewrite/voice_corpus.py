"""Measure both local decoders via API on a fixed, synthetic voice corpus."""
from base64 import b64encode
from contextlib import contextmanager
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import statistics
import subprocess as sp
import tempfile
import time
import unicodedata
from uuid import uuid4

from restore import created, database, dump, restore, lab, compose, verify_lab
from roundtrip import clients
from traffic_http import candidate

MODEL = 'sha256:1b00e7291b7c1a9f5c77ef5a9e0e4c52d1a6bbabb5782e0dfbbf6f5b29c51549'
CORPUS = '46affcf6b641730d48d168ad3d354b9bcd98dc1ee672d6edac5ca0a92e9cf445'


def corpus():
    root = Path(os.environ['ASTERING_SYNTHETIC_VOICE']).resolve(strict=True)
    total = sha256()
    series = []
    def read(name):
        path = root/name
        assert path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root)
        assert path.stat().st_size < 480045
        data = path.read_bytes()
        total.update(data)
        return data

    for folder, filename in [('generated-oral', 'oral-cases.txt'), ('heldout', 'evaluation.txt')]:
        reference = read(filename).decode().splitlines()
        assert len(reference) == 50
        series.append([(text, read(folder+f'/{i:02}.wav')) for i, text in enumerate(reference)])
    for i in range(10):
        series[1].append(('', read(f'heldout/noise-{i}.wav')))
    if total.hexdigest() != CORPUS:
        raise ValueError('Refusing to send unrecognized audio fixtures')
    return series


@contextmanager
def worker(run):
    assert not run.exists()
    run.mkdir(mode=0o700)
    os.chown(run, 1000, 1000)
    socket = run/'recognize.sock'
    name = 'astering3-asr-'+uuid4().hex[:12]
    args = ['docker', 'run', '--name', name, '--network', 'none', '--pull', 'never',
            '--rm', '-d', '--read-only', '--memory', '1300m', '--cpus', '1.8',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
            '--tmpfs', '/tmp:rw,noexec,nosuid,size=32m', '-v', str(run)+':/run/astering-navigation',
            MODEL]
    start = time.monotonic()
    container = sp.check_output(args, text=True).strip()
    try:
        for i in range(250):
            if socket.is_socket():
                print('Loaded private recognizer', round(time.monotonic()-start, 2), 's', flush=True)
                yield socket
                return
            if i % 20 == 19:
                assert sp.check_output(['docker','inspect','--format','{{.State.Running}}',container],
                                       text=True).strip() == 'true'
            time.sleep(.2)
        raise TimeoutError('No socket')
    finally:
        sp.run(['docker','stop','-t','5',container],check=True,stdout=sp.DEVNULL)


@contextmanager
def legacy(db, files, sock):
    assert db in created and sock.parent == files.parent/'run' and sock.is_socket()
    os.chown(files, 1000, 1000)
    args = [*compose, 'run', '--rm', '--pull', 'never', '--no-deps', '-d',
            '-v', str(files)+':/rehearsal', '-v', str(sock.parent)+':/run/astering-navigation:ro',
            '-e', 'ASTERING_NAVIGATION_SOCKET=/run/astering-navigation/recognize.sock',
            '-e', 'ASTERING_FILES_BASEPATH=/rehearsal', '-e', 'ASTERING_DATABASE_DATABASE='+db, 'baseline']
    container = sp.check_output(args, text=True).strip()
    try:
        base = f'http://{lab["address"](container)}:3456/api'
        lab['wait_for_service'](base)
        yield base
    finally:
        sp.run(['docker','stop','-t','5',container],check=True,stdout=sp.DEVNULL)


def distance(a, b):
    previous = list(range(len(b)+1))
    for i, c in enumerate(a):
        row = [i+1]
        for j, d in enumerate(b):
            row.append(min(row[-1]+1,previous[j+1]+1,previous[j]+(c!=d)))
        previous = row
    return previous[-1]


def clean(text):
    return ''.join(c for c in unicodedata.normalize('NFKC',text).casefold() if c.isalnum())


def measure(api, groups, name):
    _, *users = clients(api)
    result = []
    for model, actor_pair in [('balanced', users[:2]), ('clear', users[2:])]:
        for j, samples in enumerate(groups):
            actor = actor_pair[j]
            ms, words, err, characters, exact, false = [], [], 0, 0, 0, 0
            for reference, wav in samples:
                cmd = {'source': 'local', 'site_engine': model, 'audio': b64encode(wav).decode()}
                start = time.monotonic_ns()
                res = actor.post(api+'/v2/ai/navigation/transcribe', json=cmd, timeout=12)
                ms.append((time.monotonic_ns()-start)/1e6)
                assert res.status_code == 200, (name, model, j, len(ms), res.status_code)
                raw = res.json()['text']
                words.append(raw)
                if reference:
                    a, b = clean(reference), clean(raw)
                    err += distance(a,b)
                    exact += a == b
                    characters += len(a)
                else:
                    false += bool(clean(raw))
            n = sum(bool(k) for k,_ in samples)
            print(name, model, j, 'exact',exact, '/', n,'CER',round(err/characters*100,2),
                  'errors',err,'characters',characters,'false_noise', false,
                  'first',round(ms[0],1),'median',round(statistics.median(ms),1),
                  'p95',round(sorted(ms)[math.ceil(.95*len(ms))-1],1),flush=True)
            result.append(words)
    # Frozen semantic anchors from both builds. A local request cannot
    # supply a model connection or send project / conversation context.
    for text, expected in [('今天要做的任务', 'today'), ('我的笔记本在哪里', 'notes')]:
        url=api+'/v2/ai/navigation/intent'
        res=users[0].post(url,json={'method':'local','text':text},timeout=10)
        assert res.status_code==200, res.status_code
        data=res.json()
        assert data['intent']['page']==expected and not data.get('suggest_only')
        assert users[0].post(url,json={'method':'local','text':text,'surface':'board'},
                             timeout=10).status_code==400
    print(name, 'local intent OK')
    return result


def main():
    os.umask(0o077)
    verify_lab()
    groups = corpus()
    folder = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference', archive))
        with worker(root/'run') as sock:
            with candidate(db, files, NAVIGATION_SOCKET=str(sock)) as base:
                current=measure(base+'/api', groups, 'rust')
            with legacy(db, files, sock) as base:
                original=measure(base, groups, '.81')
            assert current == original, 'different transcriptions'
            # Only known, pre-hashed synthetic clips can reach this point.
            output=Path(tempfile.mkdtemp(dir=folder, prefix='voice-synthetic-'))
            (output/'decode.json').write_text(json.dumps(dict(
                reference=[[t for t,_ in group] for group in groups],
                balanced=current[:2],clear=current[2:]),ensure_ascii=False))
            print('PASS 220 matching responses, private synthetic evaluation',output.name)


if __name__ == '__main__':
    main()
