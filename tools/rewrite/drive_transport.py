"""Private Drive representations, scope, conditional requests and resumption."""
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from tempfile import TemporaryDirectory
import os

import requests
from media_lifecycle import NAME, PNG
from restore import database, dump, restore, new, old, verify_lab
from roundtrip import clients


def exercise(base, rust, remote=False):
    _, owner, other = clients(base, ('mapper','reader'))
    root=base+'/v2/drive/files'
    anon=requests.Session()
    anon.trust_env=False
    def upload(name,data,mime):
        response=owner.post(root,files={'file':(name,data,mime)},timeout=12)
        assert response.status_code==200, response.status_code
        return root+'/'+str(response.json()['file_id'])

    path=upload(NAME,PNG,'image/png')
    def get(suffix='',client=owner,**headers):
        return client.get(path+'/'+suffix,headers={'Accept-Encoding':'identity',**headers}, timeout=12)

    for suffix in ('download','preview','usages'):
        first=get(suffix)
        assert first.status_code==200,(suffix,first.status_code)
        if suffix=='usages':
            assert not first.json()
            cond={}
        else:
            assert first.content and 'private' in first.headers['Cache-Control']
            assert 'no-cache' in first.headers['Cache-Control']
            assert first.headers.get('X-Content-Type-Options')=='nosniff'
            if suffix=='download':
                assert first.content==PNG
                assert first.headers["Content-Disposition"].startswith("attachment")
            else:
                assert first.headers['Content-Type']=='image/jpeg'
            tag=first.headers['ETag']
            cond={'If-None-Match':tag}
            cached=get(suffix,**cond)
            assert cached.status_code==304 and not cached.content
            assert 'private' in cached.headers['Cache-Control']
        for who,expected in ((anon,401),(other,404)):
            r=get(suffix,who,**cond)
            assert r.status_code==expected and 'ETag' not in r.headers, (suffix,r.status_code)
            assert PNG not in r.content and NAME.encode() not in r.content
    print('PASS owner-private, conditional downloads, previews, usage and authorization before 304',flush=True)

    res=get('download')
    tag=res.headers['ETag']
    date=res.headers.get('Last-Modified')
    assert date and tag and res.headers['Content-Type']=='image/png'
    past='Sat, 01 Jan 2000 12:00:00 GMT'
    # The .81 server may announce a full Content-Length on a 412 without
    # sending any bytes. Inspect headers directly for that case only.
    for condition,value,code in [
        ('If-Range',tag,206),('If-Range','"old"',200),('If-Range','W/'+tag,200),
        ('If-None-Match',tag,304),('If-None-Match','W/'+tag,304),
        ('If-Match','"old"',412),('If-Match',tag,206),
        ('If-Modified-Since',date,304),('If-Range',date,206),
        ('If-Range',past,200),('If-Unmodified-Since',past,412)
    ]:
        headers={'Accept-Encoding':'identity','Range':'bytes=1-3',condition:value}
        with owner.get(path+'/download',headers=headers,stream=True,timeout=10) as r:
            assert r.status_code==code,(condition,code,r.status_code)
            if code!=412 or rust:
                assert r.content=={206:PNG[1:4],200:PNG,304:b'',412:b''}[code]
            if code==412 and rust:
                assert int(r.headers.get('Content-Length',0))==0
        with other.get(path+'/download',headers=headers,stream=True,timeout=10) as r:
            assert r.status_code==404 and 'ETag' not in r.headers and 'Content-Range' not in r.headers
    print('PASS strong tag or date resumes, stale or weak starts over, preconditions and foreign denials',flush=True)

    for field,a,b in [('0-4',0,4),('9-',9,len(PNG)-1),('-7',len(PNG)-7,len(PNG)-1),
                      ('2-99999',2,len(PNG)-1),('0-1,9999-',0,1),('66-70',66,70)]:
        r=get('download',Range='bytes='+field)
        assert r.status_code==206 and r.content==PNG[a:b+1],(field,r.status_code)
        assert r.headers.get('Content-Range')==f'bytes {a}-{b}/{len(PNG)}'
        assert int(r.headers['Content-Length'])==b-a+1
        assert r.headers['ETag']==tag
    for field in ('bytes=9999-','bytes=9-2','bytes=2-x'):
        r=get('download',Range=field)
        assert r.status_code==416,(field,r.status_code)
        if rust:
            assert r.headers['Content-Range']==f'bytes */{len(PNG)}'
    print('PASS checked single, suffix, open, mixed, clipped, invalid ranges with exact lengths',flush=True)

    def parts(payload, spans):
        field=','.join(f'{a}-{b}' for a,b in spans)
        r=get('download',Range='bytes='+field)
        if remote:
            assert r.status_code==200 and r.content==payload
            return
        assert r.status_code==206 and 'Content-Range' not in r.headers
        assert int(r.headers['Content-Length'])==len(r.content)
        mime=r.headers['Content-Type']
        assert mime.startswith('multipart/byteranges')
        document=BytesParser(policy=default).parsebytes(b'Content-Type: '+mime.encode()+b'\r\n\r\n'+r.content)
        segments=list(document.iter_parts())
        assert len(segments)==len(spans)
        for part,(a,b) in zip(segments,spans):
            assert part['Content-Range']==f'bytes {a}-{b}/{len(payload)}'
            assert part.get_payload(decode=True)==payload[a:b+1]
    parts(PNG,[(0,3),(9,17)])
    path=upload('field.bin',bytes(range(256))*2048,'application/octet-stream')
    data=bytes(range(256))*2048
    parts(data,[(398000,512000),(2,191002),(199999,200000)])
    whole=get('download')
    assert whole.content==data and 'no-store' in whole.headers['Cache-Control']
    assert whole.headers['Content-Disposition'].startswith('attachment')
    if rust:
        r=get('download',Range='bytes='+','.join(['1-3']*17))
        assert r.status_code==200 and r.content==data
    print('PASS exact multipart bytes across 64 KiB buffers or bounded object fallback',flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work,database('a') as db:
        files=Path(work)/'files'
        files.mkdir()
        archive=Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        for server in (old,new):
            print(server.__name__,flush=True)
            with server(db, files) as base:
                exercise(base,server is new)
        from objects_http import ephemeral
        with ephemeral() as (options,_),new(db,files,objects=options) as base:
            print('objects',flush=True)
            exercise(base,True,remote=True)


if __name__=='__main__':
    main()
