"""Role and response comparison on a private .81 dump. Never record payload values."""
import csv
import json
import os
import re
import tempfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from string import Formatter

from jsonschema import Draft202012Validator
import requests

from restore import database, verify_lab, dump, restore, old, new
from roundtrip import clients
from specification import SPEC, ROOT


SPECIFICATION = json.loads(SPEC.read_bytes())
ROLES = ['owner','reader','editor','outsider','anonymous']
# Streams and disabled integrations need their own protocol fixtures.
EXCLUDE = {36,65,66,67,114,116,121,123,124,126}
QUERY = {24:{'connection_id':'missing','version':'1'},154:{'year':2026},155:{'year':2026},
         184:{'q':'mapper'},242:{'from':'2026-12-24','to':'2026-12-26','timezone':'Asia/Shanghai'},
         256:{'size':'small'},279:{'year':2026,'month':12},365:{'q':'editor'}}
LIMIT = 4*1024*1024


# Retired discovery entries can never legitimately issue an interactive
# session. Do not waive generic changes to the route catalog or its size.
RETIRED = {
    'showcase': 'preview publish settings settings_create unpublish',
    'system': ('accounts accounts_access accounts_events accounts_revoke_access '
               'accounts_status mail_settings mail_settings_create settings_access '
               'status usage_access usage_users'),
    'other': 'ws',
}
RETIRED_NAMES={f'{g}.{a}' for g,v in RETIRED.items() for a in v.split()}


def route_catalog(data):
    names=set()
    for group,entries in data.items():
        assert isinstance(entries,dict) and entries
        for action,entry in entries.items():
            assert isinstance(entry,dict)
            assert entry['method'] in {'ANY','GET','POST','PUT','PATCH','DELETE'}
            path=entry['path']
            assert path.startswith(('/api/v1/', '/api/v2/', '/dav/', '/feeds/')) and '?' not in path
            assert re.fullmatch(r'[a-z0-9_-]+',group) and re.fullmatch(r'[a-z0-9_-]+',action)
            names.add(group+'.'+action)
    return names


def schema(operation):
    item = operation['responses'].get('200',{}).get('content',{}).get('application/json')
    if not item:
        return None
    return Draft202012Validator({'components':SPECIFICATION['components'],**item['schema']})


def catalog():
    with (ROOT/'docs/rewrite/PARITY.csv').open(encoding='utf-8-sig') as file:
        for i, method, verb, template, *_ in list(csv.reader(file))[1:]:
            n = int(i[4:])
            if verb == 'GET' and n not in EXCLUDE:
                operation = SPECIFICATION['paths'][template]['get']
                query = dict(QUERY.get(n,{}))
                if any(p.get('name')=='per_page' for p in operation.get('parameters',[])):
                    query['per_page'] = 3
                yield n, method, template, query, schema(operation)


def path(n, template, task):
    fields = {name: 9999876 for _,name,_,_ in Formatter().parse(template) if name}
    fields.update(username='mapper', project=9, project_id=9, view=64, task=task['id'],
                  task_id=task['id'],index=task['index'],entitykind='tasks',entityid=task['id'],
                  slug='never-published',kind='task')
    if n==157:
        fields.update(id=9)
    elif template.startswith('/ai/'):
        fields.update(id='b8586a86-4650-4867-a11b-d3a503e96b39')
    return template.format_map(fields)


def violations(validator, data):
    if not validator:
        return []
    result = set()
    for err in validator.iter_errors(data):
        # Paths and validator names only. Do not retain response values, URLs,
        # authentication material, personal names or free text, even on failure.
        result.add('/'.join(map(str,err.absolute_schema_path)))
        if len(result) >= 8:
            break
    return sorted(result)


def probe(client, url, params, validator):
    with client.get(url, params=params, timeout=12, allow_redirects=False, stream=True) as resp:
        code = resp.status_code
        mime = resp.headers.get('Content-Type','').split(';')[0]
        if code==429 or code>=500:
            raise RuntimeError(f'unexpected status {code}')
        result = dict(status=code,kind=mime,fields=[],invalid=[])
        if 'json' in mime:
            content = resp.raw.read(LIMIT+1,decode_content=True)
            if len(content)>LIMIT:
                raise RuntimeError('oversize fixture')
            data = json.loads(content)
            if code==200:
                result['invalid'] = violations(validator, data)
                if url.endswith('/routes'):
                    result['scopes']=route_catalog(data)
                if isinstance(data,dict):
                    # Only top-level contract fields can appear in the report.
                    result['fields'] = sorted(k for k in data if re.fullmatch('[a-zA-Z_$][a-zA-Z0-9_]{0,62}',k))
            elif isinstance(data,dict) and isinstance(data.get('code'),int):
                result['error_code'] = data['code']
        return result


def collect(base, cases):
    _, *members = clients(base)
    public = requests.Session()
    public.trust_env=False
    members.append(public)
    prefix=base+'/v2'
    task=members[0].get(prefix+'/projects/9/tasks?per_page=1',timeout=10).json()['items'][0]
    observations={}
    for n,name,template,params,validator in cases:
        endpoint = path(n,template,task)
        for tag,c in zip(ROLES,members):
            try:
                observations[n,tag] = probe(c,prefix+endpoint,params,validator)
            except Exception:
                print(f'SDK-{n:03} {name} {tag}',flush=True)
                raise
    for client in members:
        client.close()
    return observations


def compare(cases, before, after):
    differences = Counter()
    seen = set()
    rows=[]
    for n,name,*_ in cases:
        for role in ROLES:
            a,b = before[n,role],after[n,role]
            changes = [key for key in ('status','kind','fields','error_code') if a.get(key)!=b.get(key)]
            reviewed=''
            if n==220 and role!='anonymous':
                # Require the exact reduction in the nested discovery table.
                old,new=a.get('scopes',set()),b.get('scopes',set())
                if (old-new==RETIRED_NAMES and not new-old and len(old)==179
                    and set(a['fields'])-set(b['fields'])=={'showcase','system'}
                    and not set(b['fields'])-set(a['fields']) and 'fields' in changes):
                    changes.remove('fields')
                    reviewed='interactive-only: '+','.join(sorted(old-new))
                else:
                    changes.append('scopes')
            invalid = sorted(set(b['invalid']) - set(a['invalid']))
            if invalid:
                changes.append('schema')
            for label in changes:
                differences[label]+=1
            if a['status'] in [401,403,404] and b['status']==200:
                changes.append('access-review')
                differences['access-review']+=1
            if changes:
                seen.add(n)
            rows.append([f'SDK-{n:03}',name,role,a['status'],b['status'],' '.join(changes),
                         ','.join(sorted(set(a['fields'])-set(b['fields']))),
                         ','.join(sorted(set(b['fields'])-set(a['fields']))),
                         a.get('error_code'),b.get('error_code'),a['kind'],b['kind'],' '.join(invalid),reviewed])
    out=Path(os.environ['ASTERING_LAB_DIR'])/('read-matrix-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'.csv')
    with out.open('x') as file:
        writer=csv.writer(file)
        writer.writerow(['id','method','role','legacy','candidate','review','absent','extra','old_code','new_code','old_type','new_type','schema','reviewed_difference'])
        writer.writerows(rows)
    print(out.name,len(cases),'routes',len(rows),'observations',len(seen),'routes with unreviewed differences',dict(differences), sum(bool(r[-1]) for r in rows),'reviewed observations')
    return bool(seen)


def main():
    os.umask(0o077)
    verify_lab()
    cases=list(catalog())
    assert len(cases)==134
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference',archive))
        with old(db,files) as base:
            previous=collect(base,cases)
            print('Legacy matrix ready',flush=True)
        with new(db,files) as base:
            current=collect(base,cases)
            print('Candidate matrix ready',flush=True)
    return int(compare(cases,previous,current))


if __name__=='__main__':
    raise SystemExit(main())
