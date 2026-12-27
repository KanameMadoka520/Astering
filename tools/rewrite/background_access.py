"""Optional Unsplash routes: authenticate first, reject invalid inputs locally.

Use a freshly restored disposable database. Valid requests are covered separately
in drive::unsplash::tests using an injected provider. No vendor login or traffic.
"""
import os
from pathlib import Path
import tempfile

import requests
from restore import database, verify_lab, dump, restore, old, new
from roundtrip import clients

SEARCH='/backgrounds/unsplash/search?page=0'
IMAGE='/backgrounds/unsplash/images/invalid!'
SET='/projects/9/backgrounds/unsplash'


def exercise(base, candidate):
    with requests.Session() as anonymous:
        anonymous.trust_env=False
        for path in (SEARCH,IMAGE,IMAGE+'/thumb',SET):
            response=anonymous.request('PUT' if path==SET else 'GET',base+'/v2'+path,
                                       json={'id':'invalid!'} if path==SET else None,
                                       timeout=6,allow_redirects=False)
            assert response.status_code==401,(path, response.status_code)
    print('All four registered routes reject anonymous requests', flush=True)
    if not candidate:
        return
    req, owner, reader, editor, stranger=clients(base)
    before=req('/projects/9')
    for actor in (reader,stranger):
        req(SET,{'id':'invalid!'},'PUT',actor,403)
    for path in (SEARCH,IMAGE,IMAGE+'/thumb'):
        req(path,status=422)
    req(SET,{'id':'invalid!'},'PUT',status=422)
    assert req('/projects/9')==before
    print('Role checks preceded lookup. Invalid searches and IDs left the project intact.',flush=True)


if __name__=='__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root=Path(work)
        files=root/'files'
        files.mkdir()
        archive=root/'dump'
        restore(db, archive, dump('reference', archive))
        for server in [old,new]:
            with server(db, files, background_probe=True) as base:
                exercise(base, server==new)
