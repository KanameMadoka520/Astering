"""Private MCP configuration. Never target a real MCP server or print HTTP bodies."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4
from urllib.parse import urlsplit

import requests

from link_records import exchange
from mcp_catalog import key
from record_contention import compete
from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients

INFO = '/mcp/info'
MCP = '/user/settings/tcy-ai/mcp'
TEST = MCP + '/test'
PREFS = '/ai/preferences'
ALIASES = '/ai/navigation/aliases'
SETTINGS = '/ai/settings'
KEY = uuid4().hex
ENDPOINT = 'https://remote.example.invalid/mcp'
REMOTE = dict(id='finance', url=ENDPOINT, transport='streamable_http', preset='custom',
              name='账本 · Lab', enabled=True, read_tools=['list', 'account', 'list'])
PATCH = 'application/json-patch+json'
MERGE = 'application/merge-patch+json'


def session():
    s = requests.Session()
    s.trust_env = False
    return s


def same(a, b):
    # The two isolated servers listen on different origins.
    def normalized(data):
        result = dict(data)
        if '$schema' in result:
            url = urlsplit(result['$schema'])
            assert url.path.startswith('/api/v2/schemas/') and url.path.endswith('.json'), url.path
            result['$schema'] = url.path
        return result
    return normalized(a) == normalized(b)


def config(revision, *items):
    return dict(revision=revision, connections=list(items))


class Client:
    def __init__(self, base, user='mapper', rust=True):
        self.base = base + '/v2'
        self.rust = rust
        self.call, self.session = clients(base, (user,))

    def request(self, method='GET', path=MCP, body=None, status=200, *, who=None, version=None):
        headers = {}
        if method == 'PATCH':
            headers['Content-Type'] = PATCH if isinstance(body, list) else MERGE
        if version:
            headers['X-Astering-Settings-Version'] = version
        r = (who or self.session).request(method, self.base+path, json=body, timeout=12,
                                         allow_redirects=False, headers=headers)
        # Only .81's schema validation can reflect the caller's own invalid input.
        # Negative cases on .81 never carry even a synthetic secret.
        assert KEY not in r.text and all(KEY not in v for v in r.headers.values())
        assert r.status_code in ((status,) if isinstance(status, int) else status), (
            method, path, status, r.status_code)
        if path != INFO and r.status_code == 200:
            assert 'no-store' in r.headers.get('cache-control', ''), (method, path)
        return r

    def get(self, path=MCP):
        return self.request(path=path).json()

    def save(self, body):
        return self.request('PUT', MCP, body).json()

    def patch(self, body):
        return self.request('PATCH', MCP, body).json()

    def scopes(self):
        info = self.get(INFO)
        assert info['endpoint'].endswith('/api/v2/mcp')
        assert info['routes']['mcp']['access'] == {'path':'/api/v2/mcp', 'method':'ANY'}
        assert not set(info['routes']).intersection({'system', 'ai', 'tokens', 'webhooks'})
        assert 'tasks' in info['routes'] and 'projects' in info['routes']
        pid = self.call('/projects', dict(title='项目链接 · 不得继承外接工具'), status=201)['id']
        link = exchange(self.base[:-3], self.call(f'/projects/{pid}/shares',
                        dict(name='test', permission=1), status=201))
        limited = session()
        key(self.call, limited, {'tasks':['read_one']})
        for actor, denied in [(session(), 401), (link, 401 if self.rust else 403), (limited, 401)]:
            for method, path, body in [('GET', INFO, None), ('GET', MCP, None),
                                       ('PUT', MCP, config(0)), ('PATCH', MCP, dict(connections=[])),
                                       ('POST', TEST, REMOTE)]:
                expected = 403 if not self.rust and actor is limited and path == INFO else denied
                self.request(method, path, body, expected, who=actor)
            actor.close()
        print('PASS anonymous, project link and unrelated API credential refused')
        return info['routes'], info['presets']

    def rejects(self, current, files):
        assert self.get() == current
        sealed = snapshot(files)
        version = current['revision']
        c = dict(current['connections'][0])
        assert c['has_key'] and not c.get('api_key')
        for change, code in [
            (dict(id=''),422), (dict(id=' '),400), (dict(name=''),422), (dict(name='  '),400),
            (dict(enabled=1),422), (dict(transport='file'),422), (dict(preset='unknown'),422),
            (dict(read_tools=['x']*101),422), (dict(read_tools=['*']),400),
            (dict(url='bad'),400), (dict(url=ENDPOINT+'?key=redacted'),400),
            (dict(url=ENDPOINT+'#fragment'),400), (dict(url='https://user@example.invalid/mcp'),400),
            (dict(url=ENDPOINT+'/other'),400), (dict(transport='sse'),400),
            (dict(id='other'),400), (dict(user_id=99),422),
        ]:
            self.request('PUT', MCP, config(version, c | change), code)
        for data, code in [
            (config(version-1),409), (config(version,c,c),400),
            (config(version,*[dict(c,id=str(i),enabled=False) for i in range(21)]),422),
            (config(version,c)|dict(owner_id=9),422), ([],422), (config(version,[]),422),
        ]:
            self.request('PUT', MCP, data, code)
        for data, code in [
            ([dict(op='replace',path='/revision',value=version-1)],409),
            ([dict(op='add',path='/unexpected',value=True)],422),
            (dict(revision=version-1,connections=[]),409), ([],304),
        ]:
            self.request('PATCH', MCP, data, code)
        # No successful outgoing request: missing key, invalid shape or changed target.
        for change, code in [(dict(url=ENDPOINT+'/changed'),400),(dict(id='absent'),400),
                             (dict(transport='unknown'),422)]:
            self.request('POST', TEST, c|change, code)
        if self.rust:
            # Even a rejected input must not be echoed by the schema validator.
            self.request('PUT', MCP, config(version, c|dict(api_key=KEY, unknown=1)), 422)
            self.request('POST', TEST, c|dict(api_key=KEY, unknown=1), 422)
            for op in ('copy','move','test'):
                self.request('PATCH', MCP, [dict(op=op, path='/connections/0/name',
                             value='discarded', **{'from':'/connections/0/api_key'})],409)
        assert self.get() == current and snapshot(files) == sealed
        print('PASS stale, duplicate, malformed and changed-destination requests leave sealed files intact')


def snapshot(files):
    stored = {path:path.read_bytes() for path in files.rglob('.mcp-settings')}
    assert stored and all(KEY.encode() not in data for data in stored.values())
    return stored


def preferences(rev, name):
    return dict(revision=rev, default_profile='custom-1', profiles=[
        dict(id='custom-1',name=name,options=dict(mode='read',approval='smart',
             max_rounds=2,max_operations=5,timeout_seconds=10,connection_id='chat'))])


def aliases(rev, name):
    return dict(revision=rev,aliases=[dict(phrase=name,page='notes')])


def connection(name):
    return dict(assistant='chat', persona='none', connections=[dict(id='chat',name=name,kind='chat',
                model='sample',input_types=['text'],base_url='https://synthetic.example.test/v1')])


def races(a, b):
    model = connection('原始')
    model['connections'][0]['api_key'] = KEY
    a.request('POST', SETTINGS, model)
    with ThreadPoolExecutor(2) as pool:
        for i in range(12):
            saved = a.get()
            target = saved['connections'][0]
            full = config(saved['revision'], target|dict(name=f'服务 A{i}'))
            edit = [dict(op='test',path='/revision',value=saved['revision']),
                    dict(op='replace',path='/connections/0/name',value=f'服务 B{i}')]
            codes = compete(pool,
                lambda: a.request('PUT',MCP,full,(200,409)).status_code,
                lambda: b.request('PATCH',MCP,edit,(200,409)).status_code)
            assert sorted(codes) == [200,409], (i,codes)
            latest = b.get()
            assert latest['revision']==saved['revision']+1
            assert latest['connections'][0]['name']==f'服务 {"AB"[codes.index(200)]}{i}'
            assert latest['connections'][0]['has_key']
            assert same(latest, a.get())
        print('PASS 12 concurrent MCP replacement/patch pairs, exactly one winner')
        for i in range(8):
            # Two independent sections are fields of the same encrypted record.
            profile = preferences(a.get(PREFS)['revision'],f'配置{i}')
            route = aliases(b.get(ALIASES)['revision'],f'回到笔记{i}')
            compete(pool,lambda:a.request('POST',PREFS,profile),lambda:b.request('POST',ALIASES,route))
            stored, spoken = b.get(PREFS), a.get(ALIASES)
            assert stored['profiles'][0]['name'] == f'配置{i}'
            assert spoken['aliases'][0]['phrase'] == f'回到笔记{i}'
            assert stored['revision'] == profile['revision']+1 and spoken['revision']==route['revision']+1
            for path, command in [(PREFS,preferences),(ALIASES,aliases)]:
                rev = a.get(path)['revision']
                codes = compete(pool, lambda:a.request('POST',path,command(rev,'天文台'),(200,409)).status_code,
                                lambda:b.request('POST',path,command(rev,'记录点'),(200,409)).status_code)
                assert sorted(codes)==[200,409],(path,i,codes)
                assert a.get(path)['revision']==rev+1 and same(a.get(path),b.get(path))
            stamp = a.request(path=SETTINGS).headers['X-Astering-Settings-Version']
            codes = compete(pool, lambda:a.request('POST',SETTINGS,connection('甲'+str(i)),(200,409),
                                                  version=stamp).status_code,
                            lambda:b.request('POST',SETTINGS,connection('乙'+str(i)),(200,409),
                                             version=stamp).status_code)
            assert sorted(codes)==[200,409], (i,codes)
            after = a.get(SETTINGS)['connections'][0]
            assert after['name']=='甲乙'[codes.index(200)]+str(i) and after['has_key']
        print('PASS interleaved settings, templates and voice aliases preserve unrelated edits, 24 stale saves rejected')
    return a.get(), a.get(PREFS), a.get(ALIASES), a.get(SETTINGS)['connections'][0]['name']


def check_pair(base, files, reference=None):
    a = Client(base, rust=reference is not None)
    b = Client(base, 'reader', rust=reference is not None)
    discovery = a.scopes()
    if reference is None:
        assert not a.get()['connections'] and not b.get()['connections']
        current = a.save(config(0,REMOTE|dict(api_key=KEY)))
        c = current['connections'][0]
        assert c['has_key'] and not c.get('api_key') and c['read_tools']==['account','list']
        assert UUID(c['revision']).version==4 and current['revision']==1
        b.save(config(0,REMOTE|dict(name='另一账户',enabled=False)))
    else:
        expected, published = reference
        assert discovery == expected
        assert same(a.get(), published)
    other = b.get()
    assert len(other['connections']) == 1
    assert not other['connections'][0]['has_key'] and other['connections'][0]['name']=='另一账户'
    b.request('PUT',MCP,config(other['revision'],REMOTE),400)
    before = a.get()
    a.rejects(before, files)
    current = a.patch([dict(op='replace',path='/connections/0/enabled',value=False)])
    c = current['connections'][0]
    assert c['has_key'] and not c['enabled'] and c['revision'] != before['connections'][0]['revision']
    edited = a.patch(dict(connections=[c|dict(enabled=True,name='更新的账本',allow_write=True)]))
    latest = edited['connections'][0]
    assert latest['revision'] != c['revision'] and latest['allow_write'] and not latest['allow_delete']
    assert edited['revision']==before['revision']+2
    unchanged = a.save(edited)['connections'][0]
    assert unchanged['revision']==latest['revision']
    assert a.get()['connections'][0] == unchanged and b.get()==other
    print('PASS owner isolation with the same connection id, sorted catalog and policy revision behavior')
    return discovery, a.get()


def main():
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        restore(db,root/'dump',dump('reference',root/'dump'))
        with old(db,files) as base:
            previous = check_pair(base, files)
        with new(db,files) as base, new(db,files) as peer:
            check_pair(base, files, previous)
            expected, profiles, voice, model = races(Client(base), Client(peer))
            entries = snapshot(files)
            assert len(entries)==2
            # Changing just the owner of the file cannot grant access to another person's key.
            first, second = entries
            first.write_bytes(entries[second])
            second.write_bytes(entries[first])
            try:
                for person in ('mapper','reader'):
                    who = Client(base,person)
                    for method,body in [('GET',None),('PUT',config(0))]:
                        who.request(method,MCP,body,503)
                assert first.read_bytes()==entries[second] and second.read_bytes()==entries[first]
            finally:
                for path,original in entries.items():
                    path.write_bytes(original)
            print('PASS swapped sealed files rejected on read and overwrite')
        with old(db,files) as base:
            owner = Client(base, rust=False)
            assert same(owner.get(),expected)
            assert owner.get(PREFS)['profiles'][0]['name']==profiles['profiles'][0]['name']
            assert owner.get(ALIASES)['aliases']==voice['aliases']
            assert owner.get(SETTINGS)['connections'][0]['name']==model
            assert not owner.save(config(expected['revision']))['connections']
        with new(db,files) as base:
            a = Client(base)
            assert not a.get()['connections']
            a.request('PUT',MCP,config(expected['revision']+1,REMOTE),400)
            assert not a.get()['connections']
        print('PASS .81 → Rust → .81 → Rust, removed keys stay removed')


if __name__ == '__main__':
    main()
