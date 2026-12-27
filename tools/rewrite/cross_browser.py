"""Run embedded .81 Vue and built Svelte against both backends, always with new local databases."""
import os
from pathlib import Path
import tempfile
import subprocess as sp
from restore import (ROOT,verify_lab,database,dump,old,restore,session,new,psql,out,lab)


def exercise():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as tmp,database('a') as a,database('b') as b:
        root=Path(tmp)
        fa,fb=root/'a',root/'b'
        src=root/'source'
        sha=dump('reference',src)
        for db,folder in [(a,fa),(b,fb)]:
            restore(db,src,sha)
            folder.mkdir()
        web=Path(os.environ.get("A3_WEB",ROOT/'web/dist'))
        with old(a,fa) as v,new(b,fb,web_root=web) as r:
            assert v.startswith("http://") and r.startswith("http://127.0.0.1:")
            env=dict(os.environ,CROSS_OLD=v[:-4],CROSS_NEW=r[:-4])
            with (ROOT/'tools/rewrite/routes/pairing.mjs').open('rb') as f:
                sp.run(['node','--input-type=module'],cwd=ROOT/'web',env=env,stdin=f,check=True,timeout=240)
            for db,base,backend in [(a,v,'go'),(b,r,'rust')]:
                own=session(base,'mapper')
                for ui in ('vue','svelte'):
                    title='A3 pairing '+ui+' '+backend
                    tid=int(out(*psql,db,'-c',f"SELECT id FROM tasks WHERE title='{title}' AND project_id=9"))
                    assert own(f'/tasks/{tid}').json()['title']==title
                    assert out(*psql,db,'-c',f"SELECT bucket_id FROM task_buckets WHERE task_id={tid} AND project_view_id=64")=='46'
                    assert session(base,'visitor')(f'/tasks/{tid}',code=None).status_code in (403,404)
            print('PASS 4 combinations: durable task, correct lane, outsider denied')
        # Check both write sets again after closing writers and swapping servers.
        with old(b,fb) as v,new(a,fa) as r:
            for db,base in [(a,r),(b,v)]:
                own=session(base,'mapper')
                ids=out(*psql,db,'-c',"SELECT id FROM tasks WHERE title LIKE 'A3 pairing %' AND project_id=9").splitlines()
                assert len(ids)==2
                for tid in ids:
                    assert own(f'/tasks/{tid}').json()['title'].startswith('A3 pairing ')
            print('PASS both swapped servers read back all four cards')


if __name__=='__main__':
    exercise()
