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


NATIVE_SCOPES = {
    "time_entries.read_all": ("GET", "/time-entries"),
    "time_entries.create": ("POST", "/time-entries"),
    "time_entries.read_one": ("GET", "/time-entries/{}"),
    "time_entries.update": ("PUT", "/time-entries/{}"),
    "time_entries.delete": ("DELETE", "/time-entries/{}"),
    "time_entries.timer_stop": ("POST", "/time-entries/timer/stop"),
    "tasks.time_entries": ("GET", "/tasks/{}/time-entries"),
    "projects.time_entries": ("GET", "/projects/{}/time-entries"),
}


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
                if url.endswith('/info') and 'astering_modules' in data:
                    assert data['astering_modules']==['administration','invitations','time_tracking']
                    assert data['routine_check_in_guards'] is True
                    assert data['routine_progress_guards'] is True
                    assert not data['enabled_pro_features']
                    # Validate every other field against the unmodified .81 contract.
                    result['invalid'] = violations(validator, {k:v for k,v in data.items()
                        if k not in {'astering_modules','routine_check_in_guards','routine_progress_guards'}})
                    result['native_info']=True
                else:
                    result['invalid'] = violations(validator, data)
                if url.endswith('/time-entries'):
                    result['empty_time'] = (set(data)=={'$schema','items','page','per_page','total','total_pages'}
                        and data['items']==[] and data['total']==data['total_pages']==0 and data['page']==1
                        and data['per_page']==params.get('per_page',50))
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
            if (n==99 and b.get('native_info') and set(b['fields'])-set(a['fields'])=={'astering_modules','routine_check_in_guards','routine_progress_guards'}
                and set(a['fields'])<=set(b['fields']) and changes==['fields']):
                changes.remove('fields')
                reviewed='native modules and guarded check-ins and progress, all old fields schema checked'
            if (n in (160,243,290) and role!='anonymous' and (a['status'],b['status'])==(404,200)
                and changes==['status','kind','fields'] and b.get('empty_time') and not b['invalid']
                and (a['kind'],b['kind'])==('application/problem+json','application/json')):
                changes.clear()
                reviewed='native time list, verified empty for this account and fixture'
            if (n==294 and role!='anonymous' and a['status']==b['status']==404
                and changes==['error_code'] and a.get('error_code') is None and b.get('error_code')==18001):
                changes.remove('error_code')
                reviewed='native time record missing, 404 with domain code'
            if n==220 and role!='anonymous':
                # Require precisely the native scopes and retired interactive entries.
                old,new=a.get('scopes',set()),b.get('scopes',set())
                if (old-new==RETIRED_NAMES and new-old==NATIVE_SCOPES.keys() and len(old)==179
                    and set(a['fields'])-set(b['fields'])=={'showcase','system'}
                    and set(b['fields'])-set(a['fields'])=={'time_entries'} and 'fields' in changes):
                    changes.remove('fields')
                    reviewed='interactive-only: '+','.join(sorted(old-new))+' / native: '+','.join(sorted(new-old))
                else:
                    changes.append('scopes')
            invalid = sorted(set(b['invalid']) - set(a['invalid']))
            if invalid:
                changes.append('schema')
            for label in changes:
                differences[label]+=1
            if a['status'] in [401,403,404] and b['status']==200 and not (b.get('empty_time') and reviewed):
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
