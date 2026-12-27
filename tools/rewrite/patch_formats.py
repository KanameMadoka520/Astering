"""Partial updates on separate .81 and candidate processes, one restored lab DB."""
from uuid import uuid4

from roundtrip import clients, rehearse

MERGE = 'application/merge-patch+json'
OPS = 'application/json-patch+json'
SHORT = 'application/merge-patch+shorthand'


def exercise(base, history, write):
    req, owner, reader, editor, stranger = clients(base)
    for path, key, value in history:
        assert req(path)[key] == value, (path,key)
    if not write:
        return
    candidate=bool(history)
    title='海岸-'+uuid4().hex[:8]
    label='/labels/'+str(req('/labels',dict(title=title,hex_color='ab3022'),status=201)['id'])

    def patch(path,body,media=MERGE,who=owner,status=200,expect=None):
        kw={'data':body.encode()} if isinstance(body,str) else {'json':body}
        before=req(path) if status!=200 else None
        r=who.patch(base+'/v2'+path,headers={'Content-Type':media},timeout=10,**kw)
        assert r.status_code==status,(path,media,status,r.status_code)
        after=req(path)
        if before is not None:
            assert before==after, (path,'failed operation mutated state')
        if status==304:
            assert not r.content
        if expect:
            for field,value in expect.items():
                assert after[field]==value, (path,field)
        return after

    patch(label,{'title':'湖泊'},expect=dict(title='湖泊',hex_color='ab3022'))
    patch(label,{'title':'远洋'},'application/json; charset=utf-8',expect=dict(title='远洋'))
    patch(label,'{title: 渡轮}',SHORT,expect=dict(title='渡轮'))
    patch(label,{'title':'渡轮'},status=304)
    patch(label,{},status=304)
    patch(label,[{'op':'test','path':'/title','value':'渡轮'}],OPS,status=304)
    patch(label,'{title: "离岸", hex_color: "aabbcc"}',SHORT,expect=dict(title='离岸',hex_color='aabbcc'))
    patch(label,[{'op':'replace','path':'/title','value':'暂存'},
                 {'op':'test','path':'/title','value':'过期'}],OPS,status=409 if candidate else 422)
    patch(label,[{'op':'copy','from':'/hex_color','path':'/title'}],OPS,expect=dict(title='aabbcc'))
    patch(label,[{'op':'remove','path':'/hex_color'}],OPS,expect=dict(hex_color=''))
    patch(label,{'unknown':'x'},status=422)
    patch(label,{'description':None})
    patch(label,{'title':'隐私'},who=reader,status=403)
    patch(label,{'title':'撤销'},'text/plain',status=415)
    patch(label,{'title':'保留旧版'})
    history.append((label,'title','保留旧版'))
    print('Labels: 3 formats, no-op, copy/remove, atomic failure, unknown field, ACL, media type',flush=True)

    def verify(path,field,value,media=MERGE,who=owner):
        body = {field:value} if media!=OPS else [dict(op='replace',path='/'+field,value=value)]
        patch(path, body, media, who, expect={field:value})
        history.append((path,field,value))
        print(path.split('/')[1],field,'passed',flush=True)

    team='/teams/'+str(req('/teams',{'name':title},status=201)['id'])
    verify(team,'name',title+'小组',OPS)
    verify(team,'description','协作组')
    patch(team,dict(name='越权'),who=stranger,status=403)
    project='/projects/'+str(req('/projects',dict(title=title,parent_project_id=9),status=201)['id'])
    verify(project,'title',title+'项目')
    task='/tasks/'+str(req(project+'/tasks',dict(title=title),status=201)['id'])
    verify(task,'title',title+'任务',who=editor)
    patch(task,dict(title='越权'),who=reader,status=403)
    comments=task+'/comments'
    item=comments+'/'+str(req(comments,dict(comment=title),status=201)['id'])
    verify(item,'comment','海岸测绘')
    patch(item,dict(comment='越权'),who=editor,status=403)
    notice=project+'/announcement'
    req(notice,dict(title=title,content='行动计划',revision=0),'PUT')
    verify(notice,'title','工作计划')
    patch(notice,dict(title='越权'),who=reader,status=403)
    filters=req('/filters',dict(title=title,filters=dict(filter='done = false',sort_by=['id'],order_by=['desc'])),status=201)
    verify('/filters/'+str(filters['id']),'title',title+'筛选')
    view=next(v for v in req(project+'/views')['items'] if v['view_kind']=='kanban')
    verify(project+'/views/'+str(view['id']),'title','现场看板')


if __name__ == '__main__':
    rehearse(exercise)
