"""Fetch the pinned, redistributable ONNX weights at image build time only."""
from hashlib import file_digest
from pathlib import Path
from urllib.request import urlopen


SPEECH = (
    "csukuangfj2/sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03",
    "ce812cc05d858539a68dd42e86f4fd7a9ce1acf0",
)
SEMANTIC = ("Xenova/bge-small-zh-v1.5", "75c43b069aac4d136ba6bc1122f995fedcfd2781")
FILES = [
    (SPEECH, "encoder-epoch-99-avg-1.int8.onnx", 161744450, "fe0198b52626f2a1012ebb6d6a7259c5137c4c964f3a524135e353f4687b5d14"),
    (SPEECH, "decoder-epoch-99-avg-1.onnx", 11309084, "a9fe7c320337e6f510809c028a8accf074d45f42aab852e2d29830babc41a3f9"),
    (SPEECH, "joiner-epoch-99-avg-1.int8.onnx", 2581422, "aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3"),
    (SPEECH, "tokens.txt", 58806, "b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c"),
    (SEMANTIC, "onnx/model_quantized.onnx", 24010842, "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc"),
    (SEMANTIC, "tokenizer.json", 439125, "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26"),
]


def provision(directory: Path):
    directory.mkdir(exist_ok=True)
    for (repo, rev), name, size, expected in FILES:
        target = directory / Path(name).name
        if not target.exists():
            url = f"https://huggingface.co/{repo}/resolve/{rev}/{name}"
            with urlopen(url, timeout=120) as response, target.open("xb") as dest:
                while chunk := response.read(1024 * 1024):
                    if dest.tell() + len(chunk) > size:
                        raise ValueError(f"Oversize model file {name}")
                    dest.write(chunk)
        with target.open("rb") as model:
            if target.stat().st_size != size or file_digest(model, "sha256").hexdigest() != expected:
                raise ValueError(f"Incorrect model file {name}")


if __name__ == "__main__":
    provision(Path("/models"))
