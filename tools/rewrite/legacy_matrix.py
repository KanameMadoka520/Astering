"""Compare the default v1 HTTP read surface in a restored .81 copy.

No path parameters, header values other than the numeric pagination and
permission projections, or response text are exported from the experiment.
"""
import csv
from collections import Counter
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import requests

from contract_paths import withheld
from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients
from read_matrix import route_catalog, RETIRED_NAMES, NATIVE_SCOPES
from specification import ROOT

ROLES = ('owner','reader','editor','outsider','guest')
PAGE = ('x-pagination-total-pages','x-pagination-result-count','x-max-permission')
LIMIT=4*1024*1024


def paths():
    with (ROOT/'docs/rewrite/BASELINE.csv').open(encoding='utf-8-sig') as file:
        for kind, value, _ in csv.reader(file):
            if kind=='v1' and value.startswith('GET /api/v1/'):
                path=value.removeprefix('GET /api/v1')
                if not withheld(path) and not path.startswith('/docs') and path!='/ws':
                    yield path
    for name in ('csv','ticktick','vikunja-file','wekan'):
        yield f'/migration/{name}/status'


def known_fields(data):
    return sorted(k for k in data if re.fullmatch(r'[$a-zA-Z_][a-zA-Z0-9_]{0,62}',k))


def summary(user, url, params):
    with user.get(url, timeout=12, params=params, allow_redirects=False, stream=True) as resp:
        media=resp.headers.get('content-type','').split(';',1)[0].lower()
        assert re.fullmatch('[a-zA-Z0-9.+/-]*',media)
        item=dict(status=resp.status_code,media=media)
        for k in PAGE:
            if k in resp.headers:
                item[k]=int(resp.headers[k])
        if 'json' in media:
            payload = resp.raw.read(LIMIT+1,decode_content=True)
            assert len(payload)<=LIMIT
            doc=json.loads(payload)
            item['kind']=type(doc).__name__
            if resp.status_code==200:
                if url.endswith('/info') and 'astering_modules' in doc:
                    assert sorted(doc['astering_modules']) == ['administration','invitations','time_tracking']
                    assert doc['routine_check_in_guards'] is True
                    assert doc['routine_progress_guards'] is True
                    assert doc.get('enabled_pro_features') == []
                if url.endswith('/routes'):
                    item['scopes']=sorted(route_catalog(doc))
                    for scope in NATIVE_SCOPES.keys() & set(item['scopes']):
                        group,action=scope.split('.')
                        entry=doc[group][action]
                        endpoint=re.sub(r':[a-z_]+', '{}', entry['path'].removeprefix('/api/v2'))
                        assert (entry['method'],endpoint)==NATIVE_SCOPES[scope],scope
                if url.endswith('/user/timezones'):
                    assert isinstance(doc,list) and len(doc)==len(set(doc))
                    assert all(re.fullmatch(r'[A-Za-z0-9+_/.-]+',s) for s in doc)
                    item['zones']=sorted(doc)
            if isinstance(doc,dict):
                item['keys']=known_fields(doc)
                if resp.status_code>=400 and type(doc.get('code')) is int:
                    item['code']=doc['code']
            if isinstance(doc,list):
                item['count']=len(doc)
                if doc and isinstance(doc[0],dict):
                    item['children']=known_fields(doc[0])
        return item


def collect(base, cases, ids, members):
    # Reuse the exact .81 credentials. A fresh login changes the total number
    # of /user/sessions pages when a prior page was full.
    for session, username in zip(members[:4], ('mapper','reader','editor','visitor'),strict=True):
        res=session.get(base+'/v2/user', timeout=10)
        assert res.status_code==200 and res.json()['username']==username
    records={}
    for pattern in cases:
        endpoint=re.sub(':[a-zA-Z]+',lambda m:str(ids.get(m[0][1:],9999876)),pattern)
        params={'per_page':3} if pattern!='/token/test' else {}
        if pattern in ('/users','/projects/:project/projectusers'):
            params.update(s='editor')
        for role, session in zip(ROLES,members,strict=True):
            records[pattern,role]=summary(session,base+'/v1'+endpoint,params)
    return records


def compare(before, after):
    changes=[]
    reviewed=[]
    assert before.keys()==after.keys()
    for (pattern, role), left in before.items():
        right=after[pattern,role]
        assert not (left['status'] in (401,403,404) and 200<=right['status']<300), (pattern,role,'access')
        assert right['status']<500,(pattern,role,right['status'])
        allowed=set()
        if (pattern=='/info' and left['status']==right['status']==200
            and set(right['keys'])==set(left['keys'])|{'astering_modules','routine_check_in_guards','routine_progress_guards'}):
            allowed.add('keys')
        if role!='guest' and left['status']==right['status']==200:
            if pattern=='/routes':
                old,new=set(left['scopes']),set(right['scopes'])
                if (old-new==RETIRED_NAMES and new-old==NATIVE_SCOPES.keys() and len(old)==179
                    and set(left['keys'])-set(right['keys'])=={'showcase','system'}
                    and set(right['keys'])-set(left['keys'])=={'time_entries'}):
                    allowed.update(('keys','scopes'))
                else:
                    changes.append((pattern,role,'unreviewed-scope-catalog',len(old),len(new)))
            if pattern=='/user/timezones':
                old,new=set(left['zones']),set(right['zones'])
                # .81 advertises two invalid IDs and supports three additional
                # valid IDs not advertised by its stale, hardcoded catalog.
                if (old-new=={'Europe/Zaporizhzhia','Europe/Uzhhorod'} and len(old)==597
                    and new-old=={'America/Ciudad_Juarez','America/Coyhaique','Pacific/Kanton'}):
                    allowed.update(('count','zones'))
                else:
                    changes.append((pattern,role,'unreviewed-tzdb',len(old),len(new)))
        if allowed:
            reviewed.append((pattern,role,sorted(allowed)))
        for field in sorted((set(left)|set(right))-allowed):
            a,b=left.get(field),right.get(field)
            if a!=b:
                if isinstance(a,list) and isinstance(b,list):
                    a,b=sorted(set(a)-set(b)),sorted(set(b)-set(a))
                changes.append((pattern,role,field,a,b))
    report=Path(os.environ['ASTERING_LAB_DIR'])/('legacy-matrix-'+os.urandom(6).hex()+'.json')
    with report.open('x') as out:
        json.dump({'count':len(before),'changes':changes,'reviewed':reviewed},out,indent=2)
    print(report.name,len(before),'observations',len(reviewed),'reviewed observations',len(changes),'differences',dict(Counter(v[2] for v in changes)))
    return int(bool(changes))


def main():
    os.umask(0o077)
    verify_lab()
    cases=list(paths())
    assert len(set(cases))==len(cases)
    with TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        restore(db,root/'dump',dump('reference',root/'dump'))
        with old(db,files) as base:
            req,*members=clients(base)
            public=requests.Session()
            public.trust_env=False
            members.append(public)
            row=req('/projects/9/tasks',dict(title='旧版客户端'),status=201)
            tid=row['id']
            label=req('/labels',dict(title='回读'),status=201)['id']
            req(f'/tasks/{tid}/labels',dict(label_id=label),status=201)
            comment=req(f'/tasks/{tid}/comments',dict(comment='注释'),status=201)['id']
            ids=dict(username='mapper',project=9,view=64,task=tid,projecttask=tid,
                     entitykind='tasks',entityid=tid,commentid=comment,index=row['index'],label=label)
            before=collect(base,cases,ids,members)
            print('Legacy reader baseline',len(cases),'routes',flush=True)
        with new(db,files) as base:
            after=collect(base,cases,ids,members)
    return compare(before,after)


if __name__=='__main__':
    raise SystemExit(main())
