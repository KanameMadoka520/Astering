"""Optional, command-oriented X-ASR without punctuation. Build-time only."""
from hashlib import file_digest
from pathlib import Path
import shutil
import tarfile
import tempfile
from urllib.request import urlopen


MODEL = "sherpa-onnx-x-asr-zipformer-transducer-zh-en-int8-2026-06-03"
URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{MODEL}.tar.bz2"
SIZE = 136902463
DIGEST = "7592d1a1e9bc1e034c39fbaab9b0db8af46429d95d64c6e2a69593934af10e9c"
FILES = {
    "encoder-epoch-99-avg-1.int8.onnx": (161015628, "fea6a8d0066b327401b603a7deff24e685379f523771bafd5127aa572018951c"),
    "decoder-epoch-99-avg-1.onnx": (11309084, "fd2ac10c5936a1411f7a68e669e8cfec882b17791dd2ca44ab9baf69bb8ab855"),
    "joiner-epoch-99-avg-1.int8.onnx": (2581422, "82e88dad29301e29144565cd3b7347fa163f07ddb30ea60346b7c4c536adf4ba"),
    "tokens.txt": (59240, "ad0df596d9cc60c90795409549ccf7d1c4f901bdc060dd6b2b067d9ef2fddfaf"),
}


def verify(directory: Path):
    for name, (size, digest) in FILES.items():
        path = directory / name
        with path.open("rb") as f:
            if path.stat().st_size != size or file_digest(f, "sha256").hexdigest() != digest:
                raise ValueError(f"Incorrect X-ASR file {name}")


def provision(directory: Path):
    directory.mkdir(exist_ok=True)
    with tempfile.TemporaryFile() as temp:
        with urlopen(URL, timeout=180) as response:
            while chunk := response.read(1024 * 1024):
                if temp.tell() + len(chunk) > SIZE:
                    raise ValueError("Oversize X-ASR archive")
                temp.write(chunk)
        if temp.tell() != SIZE:
            raise ValueError("Incomplete X-ASR archive")
        temp.seek(0)
        if file_digest(temp, "sha256").hexdigest() != DIGEST:
            raise ValueError("Incorrect X-ASR archive")
        temp.seek(0)
        with tarfile.open(fileobj=temp, mode="r|bz2") as archive:
            for info in archive:
                name = Path(info.name).name
                if not info.isfile() or name not in FILES or info.size != FILES[name][0]:
                    continue
                with archive.extractfile(info) as source, (directory / name).open("xb") as target:
                    shutil.copyfileobj(source, target)
    verify(directory)


if __name__ == "__main__":
    provision(Path("/models/clear"))
