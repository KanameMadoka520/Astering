"""Private archive CLI with legacy and native payloads. Never print data or env."""
import os
from contextlib import ExitStack
from pathlib import Path
import tempfile
import zipfile
import subprocess as sp
from restore import (ROOT,verify_lab,database,dump,old,restore,write,check,new,compose,
                     manifest,psql,out,created)


def cli(db,files,*args,fail=False):
    assert db in created
    env={"DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
         "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
         "ASTERING_SERVICE_PUBLICURL":"http://127.0.0.1:13456/","ASTERING_FILES_BASEPATH":str(files)}
    r=sp.run([ROOT/'server/target/debug/astering',*args],env=env,capture_output=True,text=True,timeout=140)
    for s in [os.environ['LAB_PASSWORD'],os.environ['LAB_SECRET'],os.environ['LAB_LOGIN']]:
        assert s not in r.stdout+r.stderr
    assert (r.returncode!=0)==fail,(args[0],r.returncode,(r.stdout+r.stderr)[-230:])


def baseline(db,files,box):
    box.mkdir()
    os.chown(box,1000,1000)
    args=[*compose,'run','--rm','--pull','never','--no-deps','-v',str(files)+':/store','-v',str(box)+':/backup',
          '-e','ASTERING_FILES_BASEPATH=/store','-e','ASTERING_DATABASE_DATABASE='+db,'baseline','dump','--path','/backup']
    sp.run(args,stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=140,check=True)
    name=next(box.glob("*.zip"))
    with zipfile.ZipFile(name) as z:
        assert len([n for n in z.namelist() if n.startswith('database/')])==68
        assert '.env' in z.namelist()
        print('Legacy image',z.read('VERSION').decode()[:36],flush=True)
    return name


def install(db,root,name,fail=False,dry=False):
    options=['--dry-run'] if dry else []
    cli(db,root,'restore',str(name),'--preserve-config',*options,fail=fail)
    if not fail and not dry:
        assert root.stat().st_mode & 0o777 == 0o700
    if fail or dry:
        assert not root.exists()
        assert out(*psql,db,'-c',"SELECT to_regclass('public.migration') IS NULL")=='t'


def exercise():
    os.umask(0o077)
    verify_lab()
    with ExitStack() as stack:
        root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        a,b,c=[stack.enter_context(database(label)) for label in 'abc']
        fa,fb,fc=[root/label for label in 'abc']
        fa.mkdir()
        src=root/'dump'
        restore(a,src,dump('reference',src))
        with old(a,fa) as base:
            one=write(base,'源站备份')
        legacy=baseline(a,fa,root/'legacy')
        cli(b,fb,'restore',str(legacy),fail=True)
        install(b,fb,legacy,dry=True)
        install(b,fb,legacy)
        assert not (fb/'.env').exists()
        with new(b,fb) as base:
            check(base,[one])
        print('Legacy .81 ZIP, original, note and denied reader passed',flush=True)
        cli(b,fb,'migrate','up')
        with new(b,fb) as base:
            two=write(base,'恢复后新增')
        private=fb/'.records'/'archive'
        private.mkdir(parents=True)
        (private/'sample').write_bytes(b'\x00\x01\x02\xf0')
        expected=manifest(b,fb)
        dump_args=['dump','--path',str(root),'-f','native']
        unsafe = private / 'bad:name'
        unsafe.write_bytes(b'123')
        cli(b,fb,*dump_args,fail=True)
        assert not (root/'native.zip').exists()
        unsafe.unlink()
        cli(b,fb,*dump_args)
        native=root/'native.zip'
        assert (native.stat().st_mode&0o777)==0o600
        cli(b,fb,*dump_args,fail=True)
        cli(b,fb,'dump','-p',str(fb),fail=True)
        cli(b,fb,'dump','-p',str(root),'-f','../bad',fail=True)
        cli(b,root/'no-override','restore',str(native),'--preserve-config',fail=True)
        assert not (root/'no-override').exists() and manifest(b,fb)==expected
        print('Private output mode, no overwrite and no live DB restore passed',flush=True)
        with zipfile.ZipFile(native) as source:
            assert '.env' not in source.namelist()
            for attack in ['../out','files/../../out','records/tasks.copy','files/.records/archive/sample']:
                bad=root/'bad.zip'
                with zipfile.ZipFile(bad,'w',compression=zipfile.ZIP_DEFLATED) as z:
                    for part in source.namelist():
                        z.writestr(part,b'tampered' if part==attack else source.read(part))
                    if attack not in source.namelist():
                        z.writestr(attack,b'tampered')
                install(c,fc,bad,fail=True)
                assert not (root/'out').exists()
                bad.unlink()
        print('Unsafe paths, record and file damage refused before install',flush=True)
        install(c,fc,native,dry=True)
        install(c,fc,native)
        observed=manifest(c,fc)
        changed={k for k in expected[1] if expected[1][k]!=observed[1].get(k)}
        assert changed<={'astering_schema_versions'},changed
        assert expected[2]==observed[2] and expected[0]==observed[0]
        print('Native table and sequence data match except install timestamps. Files identical.',flush=True)
        with new(c,fc) as base:
            check(base,[one,two])
        cli(c,fc,'migrate','rollback-additions')
        with old(c,fc) as base:
            check(base,[one,two])
        print('Old image readback passed',flush=True)


if __name__=='__main__':
    exercise()
