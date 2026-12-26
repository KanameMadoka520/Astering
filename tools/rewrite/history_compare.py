"""Compare the two untouched project fixtures on the isolated old and new HTTP servers."""
from os import environ
from subprocess import check_output
import math
import requests
from http_lab import call

ip = check_output(['docker','inspect','--format','{{(index .NetworkSettings.Networks "astering3-lab_default").IPAddress}}','astering3-lab-baseline-1'],text=True).strip()
assert ip and environ['LAB_OLD']==f'http://{ip}:3456'
old=environ['LAB_OLD'] + '/api/v2'
reference=requests.Session()
reference.trust_env=False
auth=reference.post(old+'/login',json=dict(username='mapper',password=environ['LAB_LOGIN']),timeout=10,allow_redirects=False)
auth.raise_for_status()
reference.headers['Authorization']='Bearer '+auth.json()['token']

def compare(a,b,path):
    if isinstance(a,dict):
        assert a.keys()==b.keys(), (path,a.keys() ^ b.keys())
        for key in a:
            if key != '$schema': compare(a[key],b[key],path+'.'+key)
    elif isinstance(a,list):
        assert len(a)==len(b),(path,len(a),len(b))
        for i,(l,r) in enumerate(zip(a,b)):
            compare(l,r,path+f'[{i}]')
    elif isinstance(a,float):
        assert math.isclose(a,b,abs_tol=1e-10), (path,a,b)
    else:
        assert a==b, (path,a,b)

def check(path):
    r=reference.get(old+path,timeout=10,allow_redirects=False)
    assert r.ok,(r.status_code,path)
    compare(r.json(),call(path), path)

for name in ['ICE','ATLAS']:
    project=next(p['id'] for p in call('/projects')['items'] if p['identifier']==name)
    year=call(f'/projects/timeline?project={project}&year=2026')['first_year']
    for endpoint in ['history','timeline']:
        prefix=f'/projects/{endpoint}?project={project}&year={year}'
        for query in ['', '&timezone=Asia/Shanghai','&timezone=America/New_York','&page=2', '&day='+str(year)+'-01-01']:
            check(prefix+query)
        print(name,endpoint,'matched UTC, Shanghai, New York, second page and exact date')
