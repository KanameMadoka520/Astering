#!/usr/bin/env python3
"""Read dimensions, WebM duration and exit codes of explicitly selected lab evidence."""

import argparse
import os
from pathlib import Path
import re
import struct


def vint(header, offset, strip_marker):
    first = header[offset]
    width = 9 - first.bit_length()
    if not first or offset + width > len(header):
        raise ValueError("invalid EBML field")
    value = int.from_bytes(header[offset : offset + width], "big")
    if strip_marker:
        marker = 1 << (7 * width)
        value -= marker
        if value == marker - 1:
            value = None
    return value, offset + width


def elements(header, start, end):
    while start < end:
        key, start = vint(header, start, False)
        size, start = vint(header, start, True)
        stop = end if size is None else min(end, start + size)
        yield key, start, stop
        start = stop


def webm_metadata(header):
    if not header.startswith(b"\x1a\x45\xdf\xa3"):
        raise ValueError("missing EBML header")
    scale, duration, dimensions = 1_000_000, None, None
    for key, start, end in elements(header, 0, len(header)):
        if key != 0x18538067:  # Segment
            continue
        for field, a, b in elements(header, start, end):
            if field == 0x1549A966:  # Info
                for tag, c, d in elements(header, a, b):
                    if tag == 0x2AD7B1:  # TimestampScale in nanoseconds
                        scale = int.from_bytes(header[c:d], "big")
                    if tag == 0x4489 and d - c in (4, 8):  # Duration
                        duration = struct.unpack(">f" if d - c == 4 else ">d", header[c:d])[0]
            if field == 0x1654AE6B:  # Tracks
                for entry, c, d in elements(header, a, b):
                    if entry != 0xAE:
                        continue
                    for video, e, f in elements(header, c, d):
                        if video != 0xE0:
                            continue
                        sizes = {
                            k: int.from_bytes(header[g:h], "big")
                            for k, g, h in elements(header, e, f)
                            if k in (0xB0, 0xBA)
                        }  # PixelWidth, PixelHeight
                        if sizes.get(0xB0) and sizes.get(0xBA):
                            dimensions = sizes[0xB0], sizes[0xBA]
            if dimensions and duration is not None:
                break
    if dimensions is None:
        raise ValueError("WebM dimensions missing in first MiB")
    width, height = dimensions
    time = f", {duration * scale / 1e9:.2f} s" if duration is not None else ""
    return f"{width} × {height}{time}"


def inspect(path):
    with path.open("rb") as media:
        if path.suffix == ".png":
            header = media.read(24)
            if not header.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"):
                raise ValueError("missing PNG dimensions")
            return "{} × {}".format(*struct.unpack(">II", header[16:24]))
        if path.suffix == ".webm":
            return webm_metadata(media.read(1024 * 1024))
        value = media.read(16).strip()
        if not re.fullmatch(rb"[0-9]{1,3}", value) or int(value) > 255:
            raise ValueError("invalid exit code")
        return "exit " + value.decode("ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "artifacts", nargs="+", help="explicit lab: or user: path, using relative names"
    )
    args = parser.parse_args()
    roots = {
        "lab": Path(os.environ.get("ASTERING_LAB_DIR", "/opt/astering/worklogs/a3")),
        "user": Path("/mnt/data/astering-3-lab"),
    }
    status = 0
    for item in args.artifacts:
        source, _, name = item.partition(":")
        relative = Path(name)
        if (
            source not in roots
            or relative.is_absolute()
            or ".." in relative.parts
            or relative.suffix not in (".png", ".webm", ".exit")
        ):
            parser.error("select an explicit PNG, WebM or exit file in the lab or user evidence")
        root = roots[source].resolve()
        path = root / relative
        try:
            if path.resolve(strict=True) != path or not path.is_file():
                raise ValueError("select a regular file without symbolic links")
            result = inspect(path)
        except (FileNotFoundError, ValueError, IndexError, struct.error) as error:
            result = "missing" if isinstance(error, FileNotFoundError) else str(error)
            status = 1
        print(f"{item}\t{result}")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
