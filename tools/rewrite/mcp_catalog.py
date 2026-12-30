"""Generate the MCP task catalog from a disposable, offline .81 instance."""
import json
import os
import re
import tempfile
from pathlib import Path
from datetime import datetime, timedelta, timezone
from restore import database, dump, restore, verify_lab, old, ROOT
from roundtrip import clients
from legacy_source import read_text


def mcp(session, base, method, params):
    r=session.post(base+'/v2/mcp', json={'jsonrpc':'2.0','id':1,'method':method,'params':params},
        headers={'Accept':'application/json, text/event-stream'}, timeout=12)
    assert r.status_code==200, (r.status_code,r.text[:130])
    raw=r.text
    if 'event-stream' in r.headers.get('content-type',''):
        raw=next(line[5:] for line in raw.splitlines() if line.startswith('data:'))
    return json.loads(raw)['result']


def key(req, owner, grants):
    expires = (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
    result = req('/tokens', {'title':'Temporary lab MCP','permissions':grants,'expires_at':expires},status=201)
    owner.headers['Authorization']='Bearer '+result['token']


def fetch(base):
    req, owner, *_ = clients(base)
    config=req('/mcp/info')
    routes=config['routes']
    key(req,owner,{group:list(actions) for group,actions in routes.items()})
    tools=mcp(owner,base,'tools/list',{})['tools']
    print([t['name'] for t in tools],flush=True)

    def actions(args):
        return mcp(owner,base,'tools/call',{'name':'find_action','arguments':args})['structuredContent']['actions']
    entries=actions({})
    print(len(entries),len(routes))
    full={}
    for prefix in sorted({i['name'].split('_')[0] for i in entries}):
        for item in actions({'resource':prefix}):
            full[item['name']]=item
    assert len(full)==len(entries)
    return (tools,full,config)


def materialize(data, spec):
    tools, catalog, config = data
    scopes = {(route["method"], route["path"]): [group, action]
              for group, actions in config["routes"].items() for action, route in actions.items()}
    scopes[("GET","/api/v2/projects/:project/tasks")] = ["tasks","read_all"]
    allowed = dict(re.findall(r'"([a-z0-9-]+)":\s+(typedTool|catalogTool)',
                              read_text('pkg/modules/mcp/exposure.go')))
    operations = {op['operationId']:(path, method, op)
                  for path, verbs in spec['paths'].items() for method, op in verbs.items()
                  if isinstance(op,dict) and 'operationId' in op}
    records = []
    helper = {}
    for tool in tools:
        if tool["name"] in ("do_action","filter_syntax","find_action"):
            helper[tool["name"]] = tool
        else:
            assert tool["name"] not in catalog
            catalog[tool["name"]] = dict(name=tool["name"], input_schema=tool["inputSchema"],
                                         description=tool["description"])
    for name,item in sorted(catalog.items()):
        op = name.replace('_','-')
        assert op in allowed
        path, method, metadata = operations[op]
        if method=='put' and 'patch' in spec['paths'][path]:
            method='patch'
        group,grant = scopes[(method.upper(),'/api/v2'+path.replace('{',':').replace('}',''))]
        query={p['name']:p.get('explode',False) for p in metadata.get('parameters',[]) if p['in']=='query'}
        if method=='patch' and 'format' in item['input_schema']['properties']:
            query['format']=False
        records.append(dict(name=name,description=item['description'],schema=item['input_schema'],
                       path=path,method=method.upper(),body='requestBody' in metadata,query=query,
                       group=group,grant=grant,typed=allowed[op]=='typedTool'))
    assert len(records)==81 and len(helper)==3
    target=ROOT/'server/crates/app/src/inbound/operations.json'
    blob=json.dumps(dict(operations=records,helper=helper),ensure_ascii=False,sort_keys=True,separators=(',',':'))
    assert not any(token in blob for token in ['127.0.0.1','172.29.','Bearer ',os.environ.get('LAB_LOGIN') or 'REDACTED_LOGIN_MARKER'])
    target.write_text(blob+'\n')


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path=Path(work)
        files=path/'files'
        files.mkdir()
        restore(db,path/'dump',dump('reference',path/'dump'))
        with old(db,files) as base:
            data=fetch(base)
            spec=clients(base)[0]('/openapi.json')
            materialize(data,spec)
