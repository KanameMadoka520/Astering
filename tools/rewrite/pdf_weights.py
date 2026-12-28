"""Verify the type on the single-page synthetic arona_live.py pdf fixture."""

from math import ceil, floor
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET


def ink(source: Path, word: ET.Element) -> float:
    # Render just the printed word at four pixels per point. Both named
    # instances report the same PostScript name, even for correct glyphs.
    x, y = [floor(float(word.attrib[key]) * 4) for key in ("xMin", "yMin")]
    w = ceil(float(word.attrib["xMax"]) * 4) - x
    h = ceil(float(word.attrib["yMax"]) * 4) - y
    assert 0 < w < 1600 and 0 < h < 256 and x >= 0 and y >= 0
    data = subprocess.check_output(
        [
            "pdftoppm",
            "-gray",
            "-r",
            "288",
            "-singlefile",
            "-x",
            str(x),
            "-y",
            str(y),
            "-W",
            str(w),
            "-H",
            str(h),
            str(source),
        ]
    )
    kind, size, maximum, pixels = data.split(b"\n", 3)
    assert kind == b"P5" and maximum == b"255" and size == f"{w} {h}".encode()
    assert len(pixels) == w * h
    return 1 - sum(pixels) / (255 * len(pixels))


def verify(source: Path):
    info = subprocess.check_output(["pdffonts", str(source)], text=True)
    subsets = {line.split()[0] for line in info.splitlines()[2:] if "NotoSansSC" in line}
    document = ET.fromstring(subprocess.check_output(["pdftotext", "-bbox", str(source), "-"]))
    words = {word.text: word for word in document.iter() if word.tag.endswith("}word")}
    heading = ink(source, words["星图观测报告"])
    body = ink(source, words["可选文字保留。"])
    print(
        f"Font subsets {len(subsets)}, heading ink {heading:.4f}, body ink {body:.4f}", flush=True
    )
    assert len(subsets) == 2, "weight instances were merged"
    assert 0.10 < body < 0.23 and heading > 1.4 * body, "check the printed Chinese weights"


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
