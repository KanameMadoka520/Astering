"""Ephemeral S3 test. No production config, mounts, published ports or existing buckets."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess as sp
import tempfile
import time
import zipfile

from restore import ROOT, created, verify_lab, lab, out, psql, dump, restore, database, session, write, check, old, new, drive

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
        # Both server and CLI run in one 512 MiB cgroup. Bound Go's heap and
        # worker count there even on hosts reporting a large CPU count.
        '-e','GOMAXPROCS=2','-e','GOMEMLIMIT=280MiB',
        '-e','MINIO_ROOT_USER','-e','MINIO_ROOT_PASSWORD','-e','MINIO_BROWSER=off','-e','HOME=/tmp',
        '--entrypoint','/usr/bin/minio',IMAGE,'server','/data'],env=env,text=True).strip()
    try:
        addr=lab['address'](container)+':9000'
        def mc(*args,body=None,fail=False):
            result=sp.run(['docker','exec','-i','-e','GOMEMLIMIT=96MiB','-e','MC_HOST_lab',
                           container,'/usr/bin/mc',*args],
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


def admin(root,db,options,*args,fail=False):
    assert db in created and root.is_absolute()
    env={"DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
         "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
         "ASTERING_SERVICE_PUBLICURL":"http://127.0.0.1:13456/","ASTERING_FILES_BASEPATH":"files",
         "ASTERING_FILES_TYPE":"s3",**options}
    cmd=ROOT/'server/target'/os.environ.get('ASTERING_TEST_PROFILE','debug')/'astering'
    r=sp.run([cmd,*args],env=env,cwd=root,capture_output=True,timeout=140,text=True)
    for secret in [os.environ['LAB_PASSWORD'],os.environ['LAB_SECRET'],options['ASTERING_FILES_S3_ACCESSKEY'],
                   options['ASTERING_FILES_S3_SECRETKEY']]:
        assert secret not in r.stdout+r.stderr
    assert (r.returncode!=0)==fail,(args[0],r.returncode,(r.stdout+r.stderr)[-230:])
    return r.stdout


def archive(root,db,options,mc,records,binary):
    # All writers are stopped. Leave one local, non-public file as a sentinel.
    private=root/'files'/'.private-fixture'
    private.write_bytes(secrets.token_bytes(29))
    file_id,payload=binary
    out(*psql,db,'-c',"UPDATE files SET mime=''")
    unknown="SELECT count(*) FROM files WHERE coalesce(mime,'')=''"
    total=int(out(*psql,db,'-c',unknown))
    assert total>=3
    admin(root,db,options,'repair','file-mime-types','--dry-run')
    assert int(out(*psql,db,'-c',unknown))==total
    admin(root,db,options,'repair','file-mime-types')
    assert out(*psql,db,'-c',unknown)=='0'
    print('PASS remote MIME sample, dry-run and transaction',flush=True)
    admin(root,db,options,'migrate','audit',fail=True)
    before=json.loads(admin(root,db,options,'migrate','audit-objects'))
    assert before['clean'] and before['originals']['checked']==total
    assert len(before['originals']['manifest_sha256'])==64
    cfg=['dump','--path',str(root),'-f','objects']
    local=root/'files'/str(records[0][5])
    local.write_bytes(b'conflicting')
    admin(root,db,options,*cfg,fail=True)
    local.unlink()
    name=root/'objects.zip'
    assert not name.exists()
    admin(root,db,options,*cfg)
    with zipfile.ZipFile(name) as z:
        assert z.read('files/.private-fixture')==private.read_bytes()
        assert z.read('files/'+str(file_id))==payload
        for record in records:
            assert z.read('files/'+str(record[5]))==record[7]
    print('PASS private tree, streamed objects, conflicting local file refused',flush=True)
    with database('b') as target:
        copy=root/'target'
        copy.mkdir()
        dest=copy/'files'
        cmd=['restore',str(name),'--preserve-config']
        admin(copy,target,options,*cmd,fail=True)
        assert not dest.exists()
        key=BUCKET+'-restored'
        mc('mb','lab/'+key)
        staged={**options,'ASTERING_FILES_S3_BUCKET':key}
        admin(copy,target,staged,*cmd,'--dry-run')
        assert not dest.exists() and not mc('ls','lab/'+key).stdout
        assert out(*psql,target,'-c',"SELECT to_regclass('public.files') IS NULL")=='t'
        admin(copy,target,staged,*cmd)
        after=json.loads(admin(copy,target,staged,'migrate','audit-objects'))
        assert before==after, sorted(k for k in before if before[k]!=after[k])
        print('PASS explicit remote audit, same .81 records, sequences and streamed original hashes')
        assert not any(f.name.isnumeric() for f in dest.iterdir())
        assert (dest/private.name).read_bytes()==private.read_bytes()
        assert mc('cat','lab/'+key+'/files/'+str(file_id)).stdout==payload
        with new(target,dest,objects=staged) as base:
            check(base,records)
        with old(target,dest,objects=staged) as base:
            check(base,records)
        print('PASS nonempty bucket refused, empty dry run, separate bucket restored and read by both backends',flush=True)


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
            # The streaming client reserves multipart buffers even for a
            # 9-byte sentinel. Keep the 512 MiB server limit and use one PUT.
            mc('pipe','/tmp/sentinel',body=b'untouched')
            mc('cp','--quiet','--disable-multipart','/tmp/sentinel',prefix+str(next_id))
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
        archive(root,db,options,mc,[one,two],(item['file_id'],data))
        mc('rm',prefix+str(item['file_id']))
        missing=json.loads(admin(root,db,options,'migrate','audit-objects',fail=True))
        assert not missing['clean'] and missing['originals']['unreadable']==1
        with new(db,files,objects=unsigned) as base:
            session(base,'mapper')(large,code=404)
            print('PASS .81 unsigned payload mode retains credential, large ranges and explicit missing key')


if __name__=='__main__':
    exercise()
