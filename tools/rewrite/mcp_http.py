"""Synthetic .81 MCP token -> Rust MCP dispatch -> .81 API/MCP reread."""
import os
import tempfile
import requests
from pathlib import Path
from restore import database, dump, restore, verify_lab, new, old
from roundtrip import clients
from mcp_catalog import key, mcp


def exercise(db,files):
    grants={'mcp':['access'],'tasks':['read_one','read_all','create','update','delete'],
            'projects':['read_all','read_one','create','update','views_buckets'],
            'tasks_comments':['read_all','create'],'filters':['create','delete','read_one','update']}
    with old(db,files) as base:
        req,session,*_=clients(base)
        key(req,session,grants)
        initial={x['name'] for x in mcp(session,base,'tools/list',{})['tools']}
        assert 'tasks_create' in initial
    with new(db,files) as base:
        req,account,reader,editor,stranger=clients(base)
        info=req('/mcp/info')
        assert info['endpoint'].endswith('/api/v2/mcp')
        assert info['routes']['mcp']['access']['method']=='ANY'
        assert 'webhooks' not in info['routes'] and 'tokens' not in info['routes']
        root=base+'/v2/mcp'
        probe={'jsonrpc':'2.0','id':1,'method':'tools/list','params':{}}
        assert account.post(root,json=probe,timeout=5).status_code==401
        auth,limited=req,requests.Session()
        limited.trust_env=False
        key(auth,limited,{'tasks':['read_one']})
        assert limited.post(root,json=probe,timeout=5).status_code==403
        assert session.post(root,json=probe,headers={'Origin':'https://example.invalid'},timeout=5).status_code==403
        assert session.post(root,json=[probe]*21,timeout=5).status_code==413
        assert session.post(root,json={'jsonrpc':'2.0','method':'notifications/initialized'},timeout=5).status_code==202
        init=mcp(session,base,'initialize',{'protocolVersion':'2025-06-18','clientInfo':{'name':'Astering lab','version':'1'},'capabilities':{}})
        assert init['serverInfo']['name']=='Astering'
        assert init['protocolVersion']=='2025-06-18'
        names={x['name'] for x in mcp(session,base,'tools/list',{})['tools']}
        assert names==initial,(sorted(initial-names),sorted(names-initial))
        def call(name, args, fails=False, user=session):
            result=mcp(user,base,'tools/call',{'name':name,'arguments':args})
            assert bool(result.get('isError'))==fails,(name,str(result)[:140])
            return result.get('structuredContent')
        assert 'input_schema' not in call('find_action',{})['actions'][0]
        only=call('find_action',{'action':'project_tasks_list'})['actions']
        assert len(only)==1 and only[0]['input_schema']['required']==['project']
        call('filter_syntax',{})
        call('labels_create',{'title':'Denied'},True)
        call('tasks_create',{'title':'Missing project'},True)
        call('tasks_read',{'task':1,'unrecognised':True},True)
        call('do_action',{'action':'project_users_delete','arguments':{}},True)
        call('do_action',{'action':'mcp','arguments':{}},True)
        project=call('projects_create',{'title':'MCP ledger'})['id']
        assert call('projects_update',{'id':project,'title':'MCP updated'})['title']=='MCP updated'
        first=call('tasks_create',{'project':project,'title':'MCP draft'})
        task=first['id']
        assert call('tasks_update',{'task':task,'title':'MCP confirmed','priority':3})['title']=='MCP confirmed'
        assert call('tasks_read',{'task':task,'fields':['id','title']})=={'id':task,'title':'MCP confirmed'}
        call('tasks_read',{'task':task,'expand':['reactions']},True)
        listed=call('do_action',{'action':'project_tasks_list','arguments':{'project':project,'fields':['title'],'per_page':2}})
        assert listed['items']==[{'title':'MCP confirmed'}] and listed['total']==1
        comment=call('task_comments_create',{'task':task,'comment':'Reviewed'})
        assert comment['id']>0
        assert call('task_comments_list',{'task':task})['total']==1
        filter_id=call('do_action',{'action':'filters_create','arguments':{
            'title':'MCP days','filters':{'filter':'done = false'}}})['id']
        assert call('do_action',{'action':'filters_update','arguments':{'filter':filter_id,'title':'MCP today'}})['title']=='MCP today'
        call('do_action',{'action':'filters_delete','arguments':{'filter':filter_id}})
        auth2,secondary=req,requests.Session()
        secondary.trust_env=False
        key(auth2,secondary,{'mcp':['access'],'tasks':['read_one']})
        assert [x['name'] for x in mcp(secondary,base,'tools/list',{})['tools']]==['tasks_read']
        call('tasks_delete',{'task':task},True,secondary)
        foreign=req('/projects',{'title':'Private'},who=stranger,status=201)
        call('projects_read',{'id':foreign['id']},True)
        assert req('/tasks/'+str(task))['priority']==3
        print('MCP token gate, origin, catalog, schemas, fields, routing, writes, comments, filters and ACL passed')
    with old(db,files) as base:
        saved=mcp(secondary,base,'tools/call',{'name':'tasks_read','arguments':{'task':task,'fields':['title']}})
        assert saved['structuredContent']=={'title':'MCP confirmed'}
        print('Rust-scoped token and updated task reread by .81 MCP passed')


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path=Path(work)
        files=path/'files'
        files.mkdir()
        restore(db,path/'dump',dump('reference',path/'dump'))
        exercise(db,files)
