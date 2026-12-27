"""Ephemeral S3 test. No production config, mounts, published ports or existing buckets."""
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import re
import secrets
import subprocess as sp
import tempfile
import time

from restore import verify_lab, lab, out, psql, dump, restore, database, session, write, check, old, new, drive

IMAGE=os.environ.get('LAB_MINIO_IMAGE','minio/minio:RELEASE.2025-09-07T16-13-09Z')
BUCKET='astering-roundtrip'


@contextmanager
def ephemeral():
    assert re.fullmatch(r'[A-Za-z0-9._/-]+:[A-Za-z0-9._-]+', IMAGE)
    user='lab'+secrets.token_hex(7)
    password=secrets.token_hex(24)
    env={**os.environ,'MINIO_ROOT_USER':user,'MINIO_ROOT_PASSWORD':password}
    container=sp.check_output(['docker','run','--rm','--pull','never','-d','--read-only','--cap-drop=ALL',
        '--security-opt','no-new-privileges','--user','10001:10001','--network',lab['NETWORK'],'--memory','512m',
        '--tmpfs','/data:size=128m,uid=10001,gid=10001','--tmpfs','/tmp:size=48m,uid=10001,gid=10001',
        '-e','MINIO_ROOT_USER','-e','MINIO_ROOT_PASSWORD','-e','MINIO_BROWSER=off','-e','HOME=/tmp',
        '--entrypoint','/usr/bin/minio',IMAGE,'server','/data'],env=env,text=True).strip()
    try:
        addr=lab['address'](container)+':9000'
        def mc(*args,body=None,fail=False):
            result=sp.run(['docker','exec','-i','-e','MC_HOST_lab',container,'/usr/bin/mc',*args],
                          input=body,capture_output=True,timeout=12,
                          env={**os.environ,'MC_HOST_lab':f'http://{user}:{password}@{addr}'})
            if not fail:
                assert result.returncode==0,(args[0],result.returncode)
            return result
        for _ in range(24):
            if mc('mb','--ignore-existing','lab/'+BUCKET,fail=True).returncode==0:
                break
            time.sleep(.25)
        else:
            raise RuntimeError('No test bucket')
        print('PASS disposable MinIO bucket, no published port',flush=True)
        options={'ENDPOINT':'http://'+addr,'ACCESSKEY':user,'SECRETKEY':password,'REGION':'us-east-1',
                 'BUCKET':BUCKET,'USEPATHSTYLE':'true'}
        yield {f'ASTERING_FILES_S3_{k}':v for k,v in options.items()},mc
    finally:
        sp.run(['docker','stop','-t','5',container],check=True,stdout=sp.DEVNULL)


def exercise():
    verify_lab()
    os.umask(0o077)
    with tempfile.TemporaryDirectory() as tmp,database('a') as db,ephemeral() as (options,mc):
        root=Path(tmp)
        src=root/'source'
        files=root/'files'
        files.mkdir()
        restore(db,src,dump('reference',src))
        prefix='lab/'+BUCKET+'/files/'
        with old(db,files,objects=options) as base:
            one=write(base,'原版对象')
        assert mc('cat',prefix+str(one[5])).stdout==one[7]
        print('PASS read original object by its actual .81 key',flush=True)
        with new(db,files,objects=options) as base:
            check(base,[one])
            two=write(base,'新对象')
            assert mc('cat',prefix+str(two[5])).stdout==two[7]
            owner=session(base,'mapper')
            path='/drive/files'
            image=drive['png']()
            uploaded=owner(path,files={'file':('image.png',image,'image/png')}).json()
            fid=uploaded['file_id']
            address=path+'/'+str(fid)
            preview=owner(address+'/preview')
            assert preview.headers['Content-Type'].startswith('image/')
            response=owner(address+'/download')
            assert response.content==image
            owner(address+'/download',code=304,**{'If-None-Match':response.headers['ETag']})
            assert owner(address+'/download',code=206,Range='bytes=5-14').content==image[5:15]
            session(base,'visitor')(address+'/download',code=404)
            owner(address,method='PATCH',body={'action':'trash','revision':1})
            assert mc('cat',prefix+str(fid)).stdout==image
            owner(address,method='PATCH',body={'action':'purge','revision':2,'confirm':True,'confirm_name':'image.png'})
            assert mc('stat',prefix+str(fid),fail=True).returncode!=0
            print('PASS thumbnail, download, conditional GET, range, owner, recycle and final purge',flush=True)
            next_id=int(out(*psql,db,'-c','SELECT last_value+1 FROM files_id_seq'))
            mc('pipe',prefix+str(next_id),body=b'untouched')
            owner(path,files={'file':('existing.png', image,'image/png')},code=503)
            assert mc('cat',prefix+str(next_id)).stdout==b'untouched'
            assert out(*psql,db,'-c',f'SELECT count(*) FROM files WHERE id={next_id}')=='0'
            print('PASS existing key refused, no metadata row inserted',flush=True)
        assert not any(f.name.isnumeric() for f in files.iterdir())
        with old(db,files,objects=options) as base:
            check(base,[one,two])
        print('PASS legacy service reads both writes, no second permanent local original',flush=True)
        bad={**options,'ASTERING_FILES_S3_SECRETKEY':secrets.token_hex(24)}
        with new(db,files,objects=bad) as base:
            own=session(base,'mapper')
            own(path+'/'+str(one[5])+'/download',code=503)
        assert mc('cat',prefix+str(one[5])).stdout==one[7]
        print('PASS rejected object credential is temporary failure, bytes unchanged',flush=True)
        # A missing bucket or an interrupted upstream response must never
        # be interpreted as conclusive evidence that a specific key is gone.
        with new(db,files,objects={**options,'ASTERING_FILES_S3_BUCKET':'unknown-bucket'}) as base:
            session(base,'mapper')(path+'/'+str(one[5])+'/download',code=503)
        print('PASS missing bucket treated as storage failure',flush=True)
        unsigned={**options,'ASTERING_FILES_S3_DISABLESIGNING':'true'}
        with new(db,files,objects=unsigned) as base:
            data=secrets.token_bytes(3*1024*1024+53)
            own=session(base,'mapper')
            item=own(path,files={'file':('content.bin',data,'application/octet-stream')}).json()
            assert hashlib.sha256(mc('cat',prefix+str(item['file_id'])).stdout).digest()==hashlib.sha256(data).digest()
            assert own(path+'/'+str(item['file_id'])+'/download').content==data
            large=path+'/'+str(item['file_id'])+'/download'
            for header,expected in [('bytes=-100',data[-100:]),('bytes=77-885',data[77:886]),('bytes=1-524288',data[1:524289])]:
                result=own(large,Range=header,code=206)
                assert result.content==expected
                assert result.headers['Content-Range'].endswith('/'+str(len(data)))
            own(large,Range='bytes=8-5',code=416)
            assert own(large,Range='bytes=10-20',**{'If-Range':'"different"'}).content==data
            mc('rm',prefix+str(item['file_id']))
            own(large,code=404)
            print('PASS .81 unsigned payload mode retains credential, large ranges and explicit missing key')


if __name__=='__main__':
    exercise()
