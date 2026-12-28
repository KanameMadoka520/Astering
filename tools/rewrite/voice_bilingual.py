"""Generate independent inputs from fixed text, never from a recording."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
import json
from math import ceil
import os
from pathlib import Path
import statistics
import subprocess as sp
import tempfile
from time import monotonic_ns
import wave

from restore import ROOT, database, dump, new, restore, verify_lab
from roundtrip import clients
from voice_corpus import clean, distance, worker

DATA = Path(__file__).with_name('voice-set-b.tsv')
PLAN = 'faa27ef5bea0e3c967031a901985e78c59a4b364f2aafa1188f922d6cfd30312'
ARCHIVE = '826530766943389dad1512371db97997f51676922039268178105d79b5db8217'


def generate(folder, rows, *, repeatable=False):
    import numpy as np
    import sherpa_onnx as sh

    model = folder/'vits-melo-tts-zh_en'
    with model.with_suffix('.tar.bz2').open('rb') as f:
        from hashlib import file_digest
        assert file_digest(f, 'sha256').hexdigest() == ARCHIVE
    vocab = {row.split(' ', 1)[0] for row in (model/'lexicon.txt').read_text().splitlines()}
    # Browser flows exercise navigation and retries with the same audio every
    # time. Leave the broader ASR evaluation on the model's natural variation.
    noise = dict(noise_scale=0.0, noise_scale_w=0.0) if repeatable else {}
    settings = sh.OfflineTtsModelConfig(vits=sh.OfflineTtsVitsModelConfig(
        model=str(model/'model.onnx'), lexicon=str(model/'lexicon.txt'),
        tokens=str(model/'tokens.txt'), dict_dir=str(model/'dict'), **noise), num_threads=1)
    cfg = sh.OfflineTtsConfig(model=settings)
    assert cfg.validate()
    speaker = sh.OfflineTts(cfg)
    print('Synthetic voice', sh.__version__, len(rows), flush=True)
    import re
    for i, (_, _, text) in enumerate(rows):
        assert set(re.findall('[a-z]+', text.lower())).issubset(vocab)
        audio = speaker.generate(text, sid=0, speed=(.91,1.,1.12)[i % 3])
        samples = np.asarray(audio.samples)
        frames = np.interp(np.arange(0,len(samples),audio.sample_rate/16000),
                            np.arange(len(samples)), samples)
        pcm = (np.clip(frames,-1,1)*32765).astype('<i2').tobytes()
        assert 8000 < len(pcm) < 479920
        data = BytesIO()
        with wave.open(data,'wb') as f:
            f.setparams((1,2,16000,0,'NONE','not compressed'))
            f.writeframes(pcm)
        yield data.getvalue()


def evaluate(base, rows, clips):
    _, *users = clients(base)
    output = dict(reference=[r[2] for r in rows], expected=[r[1] for r in rows],
                  categories=[r[0] for r in rows], audio_sha256=[sha256(b).hexdigest() for b in clips])
    for model, actor in zip(['balanced','clear'],users):
        timings, words, groups = [], [], {}
        for (group, _, reference), wav in zip(rows,clips,strict=True):
            cmd = {'source': 'local', 'site_engine': model, 'audio': b64encode(wav).decode()}
            start = monotonic_ns()
            response = actor.post(base+'/v2/ai/navigation/transcribe', json=cmd, timeout=12)
            timings.append((monotonic_ns()-start)/1e6)
            assert response.status_code == 200, (model, group, len(words), response.status_code)
            text = response.json()['text']
            words.append(text)
            a,b = clean(reference),clean(text)
            stats = groups.setdefault(group,[0,0,0])
            stats[0] += a == b
            stats[1] += distance(a,b)
            stats[2] += len(a)
        output[model] = words
        output[model+'_ms'] = timings
        print(model, groups, 'API median ms',round(statistics.median(timings),1),
              'p95',round(sorted(timings)[ceil(.95*len(timings))-1],1), flush=True)
    return output


def main():
    os.umask(0o077)
    verify_lab()
    assert sha256(DATA.read_bytes()).hexdigest() == PLAN
    rows = [s.split('\t') for s in DATA.read_text().splitlines()]
    assert len(rows) == 50
    folder = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    clips = list(generate(folder/'asr-eval',rows))
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'dump'
        restore(db, archive, dump('reference', archive))
        with worker(root/'run') as sock, new(db,files,navigation_socket=sock) as base:
            output = evaluate(base,rows,clips)
    directory = Path(tempfile.mkdtemp(dir=folder,prefix='voice-set-b-'))
    result = directory/'decode.json'
    result.write_text(json.dumps(output,ensure_ascii=False))
    print('Synthetic results', directory.name, flush=True)
    sp.run(['node','tests/voice-intents.mjs',result],cwd=ROOT/'web',check=True,timeout=30)


if __name__ == '__main__':
    main()
