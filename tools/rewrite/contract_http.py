"""Operation-level router audit. Only the ephemeral loopback candidate is eligible."""
from concurrent.futures import ThreadPoolExecutor
import os,json,re,csv,requests
from specification import SPEC,ROOT

host=os.environ['LAB_ORIGIN']
assert re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{2,4}',host)
assert os.environ['DATABASE_URL'].endswith('/candidate')


def fetch(op):
    method,path=op
    with requests.Session() as session:
        session.trust_env=False
        response=session.request(method,host+path,allow_redirects=False,timeout=10)
        assert not response.is_redirect
        return response


def concrete(s):
    s=s.replace('{entitykind}','tasks').replace(':entitykind','tasks')
    s=s.replace('{entity}','task').replace(':entity/','task/')
    s=s.replace('{relationKind}','related').replace(':relationKind','related')
    return re.sub(r'\{[^}]+\}|:[a-zA-Z]+','17',s)


def probe(row):
    version,verb,path=row
    result=fetch(('OPTIONS','/api/'+version+concrete(path)))
    allowed={m.strip() for m in result.headers.get('allow','').split(',')}
    return None if verb in allowed else (version,verb,path,result.status_code,sorted(allowed))


def operations(spec):
    return {(verb.upper(),path) for path,obj in spec['paths'].items()
            for verb in obj if verb in ('get','put','post','patch','delete')}


def audit():
    canonical=operations(json.loads(SPEC.read_bytes()))
    assert len(canonical)==369
    withheld=lambda p:'unsplash' in p or '/auth/openid/' in p or bool(re.match('/migration/(todoist|trello|microsoft-todo)/',p))
    expected={(m,p) for m,p in canonical if not withheld(p)}
    assert len(expected)==355
    checks=[('v2',m,p) for m,p in sorted(expected)]
    with (ROOT/'docs/rewrite/BASELINE.csv').open(encoding='utf-8-sig') as source:
        for category,item,_ in csv.reader(source):
            if category!='v1':continue
            method,path=item.split(' /api/v1')
            if not (withheld(path) or path.startswith('/docs') or path.startswith('/test/')):
                checks.append(('v1',method,path))
    checks.extend(('v1',m,p) for m,p in [('GET','/docs.json'),('GET','/docs'),('GET','/docs/redoc.standalone.js')])
    for m,p in expected:
        if p.startswith('/migration/') and '/planka/' not in p:
            checks.append(('v1','PUT' if m=='POST' else m,p))
    with ThreadPoolExecutor(4) as executor:
        errors=list(filter(None,executor.map(probe,checks)))
    for err in errors:print(*err)
    print(f'{len(checks)-len(errors)} / {len(checks)} configured method and path pairs. No business actions sent.')
    assert not errors
    documentation(expected)


def documentation(expected):
    import yaml
    def get(path):
        result=fetch(('GET',path))
        assert result.status_code==200,(path,result.status_code)
        return result
    for fmt,dialect in [('', '3.1.0'),('-3.0','3.0.3')]:
        url='/api/v2/openapi'+fmt
        response=get(url+'.json')
        assert response.headers['Content-Type'].startswith('application/openapi+json')
        document=response.json()
        assert 'test/' not in str(document['paths'].keys())
        assert document['openapi']==dialect and document['info']['version'].startswith('3.')
        actual=operations(document)
        assert actual==expected,sorted(actual^expected)[:20]
        equivalent=get(url+'.yaml')
        assert equivalent.headers['Content-Type'].startswith('application/openapi+yaml')
        assert yaml.safe_load(equivalent.content)==document
    v1=get('/api/v1/docs.json').json()
    assert v1['swagger']=='2.0' and v1['basePath']=='/api/v1' and len(v1['paths'])>100
    for prefix,kind in [('v1','redoc'),('v2','scalar')]:
        html=get('/api/'+prefix+'/docs').text
        script='/api/'+prefix+'/docs/'+kind+'.standalone.js'
        assert script in html and 'googleapis.com' not in html and len(get(script).content)>800000
    task=get('/api/v2/schemas/Task.json').json()
    assert task==get('/api/v2/schemas/Task').json()
    nested=task['properties']['assignees']['items']['$ref']
    assert nested.startswith('/api/v2/schemas/') and 'properties' in get(nested).json()
    assert get('/api/v2/schemas/NoSuchSchema.json').json() is None
    for alias in ['/api/v2/notifications.atom','/feeds/notifications.atom']:
        r=fetch(('GET',alias))
        assert r.status_code==401 and r.headers['WWW-Authenticate'].startswith('Basic')
    print("Both OpenAPI dialects in JSON and YAML, linked schemas, v1 docs and Atom challenges passed.")


if __name__=='__main__':audit()
