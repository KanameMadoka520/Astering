"""Drive the compiled site from a synthetic microphone through isolated site ASR."""
from io import BytesIO
import os
from pathlib import Path
import subprocess as sp
import tempfile
import wave

from restore import ROOT, database, verify_lab, new, dump, restore
from voice_corpus import worker, corpus


def main():
    os.umask(0o077)
    verify_lab()
    out = Path(tempfile.mkdtemp(dir=Path(os.environ['ASTERING_LAB_DIR']).resolve(),
                                prefix='voice-browser-'))
    web = Path(os.environ.get('A3_WEB', ROOT/'web/dist'))
    reference, wav = corpus()[0][25]
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'dump'
        restore(db, archive, dump('reference', archive))
        mic = root/'voice.wav'
        with wave.open(BytesIO(wav), 'rb') as src, wave.open(str(mic), 'wb') as dst:
            assert src.getnchannels() == 1 and src.getsampwidth() == 2
            dst.setparams(src.getparams())
            silence = bytes(src.getframerate()*2)
            dst.writeframes(silence[:len(silence)//2]+src.readframes(src.getnframes())+silence*2)
        with worker(root/'run') as sock, new(db, files, web_root=web, navigation_socket=sock) as base:
            env = dict(os.environ, LAB_ORIGIN=base.removesuffix('/api'), WALK_OUTPUT=str(out),
                       TEST_VOICE=str(mic), TEST_SAID=reference)
            print('browser evidence', out.name, flush=True)
            sp.run(['node', 'tests/voice-site.mjs'], cwd=ROOT/'web', env=env, check=True, timeout=160)


if __name__ == '__main__':
    main()
