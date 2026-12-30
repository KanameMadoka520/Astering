"""Produce a version-agnostic asset directory for draining old browser tabs.

All .81 inputs come from the pinned, network-isolated synthetic image.
The resulting directory contains no credentials, entry point or API data.
"""
from collections import Counter
import csv
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlparse

import requests

from distribution.package import ENCODED, PDF_FONT, verify_encodings, verify_pdf_font
from restore import ROOT, verify_lab, lab, compose, out

WORKER='fe50f46aed316720529eeb43106658207633a7407ebad6d8632ed71bf24ee207'
PATTERN=re.compile(r'assets/[a-zA-Z0-9._-]+-[a-zA-Z0-9_-]{8}\.(js|css|svg|webp|png|woff2|avif|wasm|jpg|glb)')
EMOJIS=re.compile(r'assets/emojis-[a-zA-Z0-9_-]{8}\.json')
EMOJI_SOURCE='assets/public/emojis.json'
DICTIONARY_SOURCE = 'assets/i18n/lang'
# Only the external catalogues shipped by web/src/i18n/messages.svelte.ts.
# English and simplified Chinese are embedded. Do not copy generic JSON.
LANGUAGES = frozenset(
    'ar-SA bg-BG cs-CZ da-DK de-DE de-swiss el-GR es-ES fa-IR fi-FI fr-FR he-IL '
    'hr-HR hu-HU it-IT ja-JP ko-KR lt-LT nl-NL no-NO pl-PL pt-BR pt-PT ru-RU '
    'sl-SI sv-SE tr-TR uk-UA vi-VN zh-TW'.split()
)
DICTIONARY = re.compile(
    r'assets/(' + '|'.join(sorted(LANGUAGES)) + r')-[a-zA-Z0-9_-]{8}\.json'
)
LEGACY={'js':{'text/javascript','application/javascript'},'css':{'text/css'}}
AUXILIARY={'images/brand/avatar.webp','fonts/NotoSansSC.ttf'}
MEDIA={'woff2':{'font/woff2'},'webp':{'image/webp'},'png':{'image/png'}}
MAX_FILE=20*1024*1024
MAX_BUNDLE=96*1024*1024


def old_endpoint():
    service=out(*compose,'ps','-q','baseline')
    assert service and out('docker','inspect','-f','{{.Config.Image}}',service)=='astering:v2.7.1-aster.81'
    target=os.environ['LAB_OLD']
    assert target=='http://'+lab['address'](service)+':3456'
    assert urlparse(target).hostname
    return target


def fetch(session,base,path,formats):
    with session.get(base+'/'+path,timeout=12,allow_redirects=False,stream=True) as response:
        assert response.status_code==200 and response.headers['Content-Type'].split(';')[0] in formats,path
        assert 'Set-Cookie' not in response.headers and 'private' not in response.headers.get('Cache-Control','')
        content=bytearray()
        for chunk in response.iter_content(chunk_size=65536):
            content.extend(chunk)
            assert len(content)<=MAX_FILE,path
        assert content,path
        return bytes(content)


def allowed_path(name, source):
    return (
        name in AUXILIARY or PATTERN.fullmatch(name)
        or (source == '3' and (
            EMOJIS.fullmatch(name) or DICTIONARY.fullmatch(name) or PDF_FONT.fullmatch('site/' + name)
        ))
    )


def source_inventory(manifest):
    """Map the 3.0.0 manifest's original keys to the same checked-in files."""
    inventory = dict(manifest)
    prefixes = ('../frontend/src/i18n/lang/', '../' + DICTIONARY_SOURCE + '/')
    pairs = [('../frontend/public/emojis.json', '../' + EMOJI_SOURCE)]
    pairs.extend((key, prefixes[1] + key[len(prefixes[0]):])
                 for key in manifest if key.startswith(prefixes[0]))
    for previous, current in pairs:
        if previous in inventory:
            row = inventory.pop(previous)
            assert current not in inventory and row.get('src') == previous, previous
            inventory[current] = {**row, 'src': current}
    return inventory


def check_dictionary(name, data, manifest=None):
    match = DICTIONARY.fullmatch(name)
    if not match:
        return
    src = f'{DICTIONARY_SOURCE}/{match[1]}.json'
    if manifest is not None:
        entry = manifest.get('../' + src)
        assert entry and entry.get('src') == '../' + src and entry.get('file') == name, name
    path = ROOT / src
    assert path.resolve(strict=True) == path and path.is_file(), name
    assert 0 < path.stat().st_size <= MAX_FILE and path.read_bytes() == data, name


def check_dictionary_inventory(manifest, files):
    expected = {f'../{DICTIONARY_SOURCE}/{code}.json' for code in LANGUAGES}
    sources = {key for key in manifest if key.startswith('../' + DICTIONARY_SOURCE + '/')}
    shipped = {name for name in files if DICTIONARY.fullmatch(name)}
    if not sources and not shipped:
        return  # Older candidate builds predate external language packs.
    assert sources == expected and len(shipped) == len(expected), 'Incomplete language inventory'
    assert {manifest[key]['file'] for key in sources} == shipped, 'Language files differ from Vite'


def candidate_assets(web):
    assets = web / 'assets'
    assert assets.is_dir() and not assets.is_symlink()
    files = {}
    for path in sorted(assets.iterdir()):
        assert not path.is_symlink() and path.is_file(), path.name
        size = path.stat().st_size
        assert 0 < size <= MAX_FILE, path.name
        name = 'site/assets/' + path.name
        assert ENCODED.fullmatch(name) or allowed_path('assets/' + path.name, '3'), path.name
        files[name] = {'size': size}
    verify_encodings(files)
    # Encodings are representations served at their original URL by the live
    # release. The bridge keeps only the public identity asset inventory.
    return [web / name.removeprefix('site/') for name in files if not ENCODED.fullmatch(name)]


def build(root,web,base):
    dest=root/'assets'
    dest.mkdir()
    (root/'fonts').mkdir()
    (root/'images/brand').mkdir(parents=True)
    records={}
    size=0

    def save(target,data,source):
        nonlocal size
        assert allowed_path(target,source) and 0<len(data)<=MAX_FILE
        sha=sha256(data).hexdigest()
        verify_pdf_font('site/' + target, sha)
        if target in records:
            assert records[target][1]==sha,'Conflicting immutable path '+target
            return
        size+=len(data)
        assert size<=MAX_BUNDLE
        file=root/target
        with file.open('xb') as f:
            f.write(data)
        records[target]=(source,sha,len(data))

    with requests.Session() as s:
        s.trust_env=False
        sw=fetch(s,base,'sw.js',LEGACY['js'])
        assert sha256(sw).hexdigest()==WORKER
        old=re.findall(r'"revision":null,"url":"(assets/[^"]+)"',sw.decode())
        assert len(set(old))==len(old)==437
        for path in sorted(old):
            hit=PATTERN.fullmatch(path)
            assert hit and hit[1] in LEGACY
            save(path,fetch(s,base,path,LEGACY[hit[1]]),'81')
        # The old install manifest lists scripts and styles only. Seven more
        # immutable resources are loaded lazily by those files.
        refs=set()
        for path in old:
            refs.update(re.findall(r'(?:^|[^a-zA-Z0-9._/-])/?(assets/[a-zA-Z0-9._-]+\.[a-z0-9]{2,6})',
                                   (root/path).read_text()))
        missing=refs-set(old)
        assert len(missing)==7
        for path in sorted(missing):
            hit=PATTERN.fullmatch(path)
            assert hit and hit[1] in MEDIA
            save(path,fetch(s,base,path,MEDIA[hit[1]]),'81')
    # .81 loaded the PDF typeface and its brand portrait on demand.
    for path in sorted(AUXILIARY):
        src=ROOT/'assets/public'/path
        assert not src.is_symlink() and src.stat().st_size<=MAX_FILE
        save(path,src.read_bytes(),'81')
    assert web.is_absolute() and web.is_dir()
    manifest=web/'.vite/manifest.json'
    assert manifest.resolve(strict=True)==manifest and manifest.is_file() and manifest.stat().st_size<=MAX_FILE
    inventory=source_inventory(json.loads(manifest.read_text()))
    entry=inventory.get('../'+EMOJI_SOURCE)
    emoji=None
    if entry is not None:
        emoji=entry['file']
        assert entry['src']=='../'+EMOJI_SOURCE and EMOJIS.fullmatch(emoji)
    for path in candidate_assets(web):
        target='assets/'+path.name
        data=path.read_bytes()
        if EMOJIS.fullmatch(target):
            assert target==emoji and data==(ROOT/EMOJI_SOURCE).read_bytes()
        check_dictionary(target, data, inventory)
        save(target,data,'3')
    assert emoji is None or emoji in records
    check_dictionary_inventory(inventory, records)
    assert any(value[0]=='3' for value in records.values())
    with (root/'files.csv').open('x') as out:
        writer=csv.writer(out,lineterminator='\n')
        writer.writerow(['file','build','sha256','size'])
        for path,fields in sorted(records.items()):
            writer.writerow([path,*fields])
    print('PASS immutable union',dict(Counter(v[0] for v in records.values())),size,'bytes',flush=True)
    return records


def verify(root):
    assert not root.is_symlink()
    listed=set()
    with (root/'files.csv').open() as manifest:
        for row in csv.DictReader(manifest):
            name=row['file']
            source=row['build']
            assert source in {'81','3'} and allowed_path(name,source) and name not in listed
            file=root/name
            assert file.resolve(strict=True)==file and file.is_file() and 0<file.stat().st_size==int(row['size'])<=MAX_FILE
            data=file.read_bytes()
            assert sha256(data).hexdigest()==row['sha256']
            verify_pdf_font('site/' + name, row['sha256'])
            if EMOJIS.fullmatch(name):
                assert data==(ROOT/EMOJI_SOURCE).read_bytes()
            check_dictionary(name, data)
            listed.add(name)
    assert not (root/'assets').is_symlink()
    assert AUXILIARY.issubset(listed)
    assert listed==AUXILIARY|{'assets/'+f.name for f in (root/'assets').iterdir()}
    return listed


def main():
    os.umask(0o077)
    verify_lab()
    folder=Path(os.environ['ASTERING_LAB_DIR']).resolve()
    web=Path(os.environ.get('A3_WEB',ROOT/'web/dist')).resolve(strict=True)
    assert web==ROOT/'web/dist' or web.is_relative_to(folder)
    assert (web/'.vite/manifest.json').is_file()
    root=Path(tempfile.mkdtemp(prefix='bridge-',dir=folder))
    records=build(root,web,old_endpoint())
    assert verify(root)==set(records)
    print(root.name,sha256((root/'files.csv').read_bytes()).hexdigest())


if __name__=='__main__':
    main()
