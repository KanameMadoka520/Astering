"""Verify .81 authorization differences between redirected and distinct routes."""
from datetime import datetime, timedelta, timezone

import requests
from roundtrip import rehearse, clients

PROBES = [
    ('projects','projectusers','GET','/v1/projects/9/projectusers?s=reader'),
    ('projects','users_search','GET','/v2/projects/9/users/search?s=reader'),
    ('other','avatar','GET','/v1/avatar/reader'),
    ('other','avatar','GET','/v2/avatar/reader'),
    ('other','logout','POST','/v2/logout'),
    (None,None,'POST','/v1/user/logout'),
]


def exercise(base, history, write):
    req, owner, reader, editor, stranger=clients(base)
    routes=req('/routes')
    grants=list(dict.fromkeys((g,p) for g,p,*_ in PROBES if g))
    expiry=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()

    def issue(creator,g,p):
        assert p in routes[g]
        return req('/tokens',{'permissions':{g:[p]},'title':'synthetic','expires_at':expiry},
                   who=creator,status=201)

    def verify(g,p,token):
        with requests.Session() as client:
            client.trust_env=False
            client.headers['Authorization']='Bearer '+token
            for group,permission,verb,path in PROBES:
                r=client.request(verb,base+path,timeout=10,allow_redirects=False)
                wanted=200 if (g,p)==(group,permission) else 401
                assert r.status_code==wanted,(g,p,path,r.status_code,wanted)
                if wanted!=200:
                    continue
                if p=='logout':
                    assert 'oidc_logout_url' not in r.json()
                    assert 'max-age=0' in r.headers.get('Set-Cookie','').lower() or 'expires=' in r.headers.get('Set-Cookie','').lower()
                elif p=='avatar':
                    assert r.headers.get('Content-Type','').startswith('image/')
                else:
                    rows=r.json() if verb=='GET' and path.startswith('/v1/') else r.json()['items']
                    assert isinstance(rows,list)
                    assert all(not row.get('email') for row in rows)
    if write:
        history.append([(g,p,issue(owner,g,p)['token']) for g,p in grants])
    for version in history:
        for record in version:
            verify(*record)
    if write and len(history)>1:
        for p in ('projectusers','users_search'):
            record=issue(stranger,'projects',p)
            path=next(r[3] for r in PROBES if r[1]==p)
            with requests.Session() as client:
                client.trust_env=False
                client.headers['Authorization']='Bearer '+record['token']
                assert client.get(base+path,timeout=10).status_code==403
                req('/tokens/'+str(record['id']),method='DELETE',who=stranger,status=204)
                assert client.get(base+path,timeout=10).status_code==401
    # The logout key represents no browser session. Keep all four sessions live.
    for member in [owner,reader,editor,stranger]:
        assert req('/user',who=member)['username']
    print('Verified',len(history),'sets of independent grants and session boundaries',flush=True)


if __name__=='__main__':
    rehearse(exercise)
