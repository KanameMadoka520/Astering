"""Build a character vocabulary for X-ASR's offline contextual decoder."""
from pathlib import Path


def is_han(value):
    return len(value) == 1 and "\u3400" <= value <= "\u9fff"


def prepare_tokens(source, words):
    # X-ASR marks each Chinese symbol as a word start. sherpa-onnx cjkchar
    # looks up the literal character for a hotword. Keep every numeric ID,
    # punctuation and English subword intact, and keep the original file.
    tokens = set()
    indices = set()
    lines = []
    for line in source.splitlines():
        symbol, number = line.rsplit(" ", 1)
        if symbol.startswith("▁") and is_han(symbol[1:]):
            symbol = symbol[1:]
        index = int(number)
        if not symbol or symbol in tokens or index in indices:
            raise ValueError("Duplicate or missing vocabulary entry")
        tokens.add(symbol)
        indices.add(index)
        lines.append(f"{symbol} {number}")
    if indices != set(range(len(lines))):
        raise ValueError("Unexpected token index range")
    if not words or len(set(words)) != len(words) or any(
        not 2 <= len(word) <= 12 or not all(is_han(c) and c in tokens for c in word)
        for word in words
    ):
        raise ValueError("Expected distinct command terms covered by the pinned vocabulary")
    return "\n".join(lines) + "\n"


def prepare(models):
    source = (models / "tokens.txt").read_text(encoding="utf-8")
    commands = Path(__file__).with_name("commands.txt").read_text(encoding="utf-8").splitlines()
    (models / "tokens-cjk.txt").write_text(prepare_tokens(source, commands), encoding="utf-8")


if __name__ == "__main__":
    prepare(Path("/models"))
    if Path("/models/clear").is_dir():
        prepare(Path("/models/clear"))
