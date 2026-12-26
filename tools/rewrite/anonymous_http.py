"""Anonymous SDK method parity. Local disposable databases with synthetic fixtures only."""
import csv
import os
from collections import Counter
from pathlib import Path
import tempfile

import requests
from restore import ROOT, database, verify_lab, dump, restore, old, new, manifest
from contract_paths import concrete, withheld


def methods():
    with (ROOT/'docs/rewrite/PARITY.csv').open(encoding='utf-8-sig') as source:
        for i,name,verb,path,*_ in list(csv.reader(source))[1:]:
            if verb == 'GET' or withheld(path):
                continue
            yield i, name, verb, concrete(path)


def observe(base,cases):
    with requests.Session() as client:
        client.trust_env=False
        for i,name,method,path in cases:
            client.cookies.clear()
            params = {}
            if method == 'PATCH':
                params.update(json=[],headers={'Content-Type':'application/json-patch+json'})
            elif method != 'DELETE':
                params.update(json={})
            try:
                reply=client.request(method,base+'/v2'+path,timeout=10,allow_redirects=False,**params)
            except requests.RequestException as error:
                raise RuntimeError(f'{i} {name} anonymous request aborted') from error
            with reply as r:
                if r.status_code == 429 or r.status_code>=500:
                    raise RuntimeError(f'{i} HTTP {r.status_code}')
                yield i,name,r.status_code


def verify(db,files,engine,cases):
    # The disposable .81 compose service explicitly enables registration.
    # Match that switch for this comparison only. Keep the candidate's actual
    # default closed and continue to test the closed path in identity tests.
    options = {"enable_registration": True} if engine is new else {}
    with engine(db,files,**options) as base:
        with requests.Session() as client:
            client.trust_env=False
            info=client.get(base+"/v2/info",timeout=10).json()
            assert info["auth"]["local"]["registration_enabled"] is True
        before = manifest(db,files)
        result = list(observe(base,cases))
        after = manifest(db,files)
        changed = [table for table,digest in before[1].items() if digest != after[1].get(table)]
        assert not changed and before==after, (engine.__name__,changed)
        print(engine.__name__,len(result),'anonymous methods, no database or file changes',
              dict(Counter(x[2] for x in result)),flush=True)
        return result


def main():
    os.umask(0o077)
    verify_lab()
    cases=list(methods())
    assert len(cases)==220
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference',archive))
        # Give each group its own process. Both versions count all public
        # credential paths in the same rate-limit bucket, including malformed
        # requests. Leave both versions' limiter configurations intact.
        groups = [cases[i:i+48] for i in range(0,len(cases),48)]
        previous=[row for group in groups for row in verify(db,files,old,group)]
        current=[row for group in groups for row in verify(db,files,new,group)]
    changed=0
    for (i,name,a),(_,_,b) in zip(previous,current,strict=True):
        if a!=b:
            print(i,name,a,b)
            changed+=1
        if b<300 and a>=300:
            raise RuntimeError('Unexpected public operation: '+i)
    print(changed,'status differences')
    return int(changed!=0)


if __name__=='__main__':
    raise SystemExit(main())
