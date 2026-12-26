"""Bundle only manually approved, byte-identical browser screenshots into one offline HTML file."""
import argparse
import base64
import hashlib
from html import escape
import json
from pathlib import Path
import struct
import zlib

HERE = Path(__file__).resolve().parent


def read_png(root: Path, relative: str, expected: str) -> tuple[int, int, str]:
    path = (root / relative).resolve(strict=True)
    if not path.is_relative_to(root) or path.suffix != '.png' or path.stat().st_size > 4_194_304:
        raise ValueError(f'Unexpected file {relative}')
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected or not data.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError(f'Review required for {relative}')
    # Preserve the complete PNG while rejecting additional chunks, including text and EXIF.
    offset, chunks = 8, []
    while offset < len(data):
        size, tag = struct.unpack_from('>I4s', data, offset)
        end = offset + 8 + size
        if tag not in [b'IHDR', b'IDAT', b'IEND'] or end + 4 > len(data):
            raise ValueError(f'Unexpected PNG metadata in {relative}')
        if zlib.crc32(data[offset + 4:end]) != struct.unpack_from('>I', data, end)[0]:
            raise ValueError(f'Corrupt PNG {relative}')
        chunks.append(tag)
        offset = end + 4
    if len(chunks) < 3 or chunks[0] != b'IHDR' or chunks[-1] != b'IEND' or set(chunks[1:-1]) != {b'IDAT'}:
        raise ValueError(f'Invalid chunks in {relative}')
    width, height = struct.unpack_from('>II', data, 16)
    if not (1 <= width <= 4096 and 1 <= height <= 4096):
        raise ValueError(f'Unexpected dimensions in {relative}')
    return width, height, base64.b64encode(data).decode('ascii')


def render(selection, roots):
    count, links, sections = 0, [], []
    for number, chapter in enumerate(selection, 1):
        title = escape(chapter['title'])
        links.append(f'<a href="#c{number}"><b>{number:02}</b>{title}</a>')
        sections.append(f'<section id="c{number}"><header><b>{number:02}</b>'
                        f'<div><h2>{title}</h2><p>{escape(chapter["intro"])}</p></div></header>')
        for row in chapter['rows']:
            images, layouts = [], []
            for item in row:
                count += 1
                root, relative = item['file'].split('/', 1)
                width, height, payload = read_png(roots[root], relative, item['sha256'])
                title, caption = escape(item['title']), escape(item['caption'])
                portrait = height > width
                layouts.append('phone' if portrait else 'wide')
                loading = 'eager' if count == 1 else 'lazy'
                images.append(
                    f'<figure><button class="plate" type="button" aria-haspopup="dialog" '
                    f'aria-label="查看图 {count:02} · {title}">'
                    f'<img width="{width}" height="{height}" alt="{title}" '
                    f'loading="{loading}" decoding="async" src="data:image/png;base64,{payload}"></button>'
                    f'<figcaption><div><b>{count:02}</b><h3>{title}</h3>'
                    f'<small>{width} × {height}</small></div><p>{caption}</p></figcaption></figure>'
                )
            sections.append(f'<div class="row {"-".join(layouts)}">{"".join(images)}</div>')
        sections.append('</section>')
    script = (HERE / 'reader.js').read_text(encoding='utf-8')
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode('ascii')
    template = (HERE / 'reader.html').read_text(encoding='utf-8')
    return (template.replace('@@DIGEST@@', digest).replace('@@JS@@', script)
            .replace('@@COUNT@@', str(count)).replace('@@NAV@@', ''.join(links))
            .replace('@@SECTIONS@@', ''.join(sections)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--board', required=True, type=Path, help='Root of local synthetic lab evidence')
    parser.add_argument('--selected', required=True, type=Path, help='Pre-selected synthetic PNG directory')
    parser.add_argument('--output', required=True, type=Path, help='Write a single HTML file')
    args = parser.parse_args()
    roots = {key: getattr(args, key).resolve(strict=True) for key in ('board', 'selected')}
    document = render(json.loads((HERE / 'selection.json').read_text(encoding='utf-8')), roots)
    if args.output.suffix != '.html' or args.output.is_symlink():
        parser.error('Output must be an HTML file')
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_bytes(document.encode('utf-8'))
    print(f'{args.output.name}  {len(document.encode("utf-8")):,} bytes')


if __name__ == '__main__':
    main()
