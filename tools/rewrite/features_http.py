"""Verify matching .81 public metadata and the restricted variant on two loopback instances."""
import os
import sys
import requests
from contract_paths import NATIVE_GUARDS, verify_guards
from preview import run


def check(restricted):
    from http_lab import owner, origin, base
    public = requests.Session()
    public.trust_env = False
    old = public.get(os.environ['LAB_OLD'] + '/api/v2/info', timeout=10).json()
    current = public.get(base + '/info',timeout=10).json()
    for data in [old,current]:
        assert data.pop('$schema') and data.pop('version') and data.pop('frontend_url')
    assert current.pop('astering_modules')==['administration','invitations','time_tracking']
    verify_guards(current)
    for key in NATIVE_GUARDS:
        del current[key]
    assert current['auth']['local']['registration_enabled'] is False
    old['auth']['local']['registration_enabled'] = False
    if restricted:
        old.update(task_comments_enabled=False,task_attachments_enabled=False,email_reminders_enabled=False,
                   motd="工作台 <b>maintenance</b>",
                   legal={'privacy_policy_url':'https://legal.example.test/private','imprint_url':'javascript:alert(1)'})
    assert old == current, {k:(old.get(k),current.get(k)) for k in old.keys()|current.keys() if old.get(k)!=current.get(k)}
    task = owner.get(base+'/projects/9/tasks?per_page=1',timeout=10).json()['items'][0]['id']
    url = f'/tasks/{task}'
    data = owner.get(base+url+'?expand=comment_count&expand=comments',timeout=10).json()
    assert ('comment_count' in data) != restricted
    paths = public.get(base+'/openapi.json',timeout=10).json()['paths']
    for path in ['/tasks/{task}/comments','/tasks/{task}/attachments']:
        assert (path in paths) != restricted, path
    variants = paths['/{entitykind}/{entityid}/reactions']['get']['parameters'][0]['schema']['enum']
    assert variants == (['tasks'] if restricted else ['tasks','comments'])
    for v in ['v1','v2']:
        api = f'{origin}/api/{v}'
        routes = owner.get(api+'/routes',timeout=10).json()
        assert ('tasks_comments' in routes) != restricted
        for suffix in ['/comments','/attachments','/reactions']:
            actual = owner.get(api+url+suffix,timeout=10).status_code
            expected = 404 if restricted and suffix!='/reactions' else 200
            assert actual == expected,(api,url,suffix,actual)
        if restricted:
            verb = 'PUT' if v=='v1' else 'POST'
            response = owner.request(verb,api+url+'/comments',json={'comment':'disabled'},timeout=10)
            assert response.status_code == 404,(v,verb,response.status_code,response.headers.get("allow"))
    mcp = owner.get(base+'/mcp/info',timeout=10).json()['routes']
    assert ('tasks_comments' in mcp) != restricted
    print('Restricted' if restricted else 'Default','metadata, task expansions, comments, attachments, reactions, scopes and MCP passed.')


if __name__ == '__main__':
    if len(sys.argv)>1:
        check(sys.argv[1]=='restricted')
    else:
        for mode in ('default','restricted'):
            if run([sys.executable,'-B',__file__,mode],restricted=mode=='restricted'):
                sys.exit(1)
