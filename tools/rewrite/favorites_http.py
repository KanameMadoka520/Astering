"""Favorites deep links, three virtual views, pagination and real project ACL."""
from roundtrip import clients, rehearse
from shared_records import replace


def exercise(base, history, write):
    req, owner, reader, editor, stranger = clients(base)
    url = '/projects/-1'

    def ids(who=owner, path='/tasks'):
        return {r['id'] for r in req(url+path,who=who)['items']}

    def check(user, project, active, finished, era):
        assert req(url,who=user)['max_permission']==0
        assert {v['id'] for v in req(url,who=user)['views']}=={-1,-2,-3}
        for v in (-1,-2,-3):
            view='/views/'+str(v)
            entry=req(url+view,who=user)
            assert entry['project_id']==-1 and entry['id']==v
            visible=ids(user,view+'/tasks')
            assert active in visible, (era,v,'active missing')
            assert (finished in visible)==(v!=-1), (era,v,'done filter',finished in visible)
            response=user.get(base+'/v1'+url+view+'/tasks',timeout=10)
            assert response.status_code==200 and {row['id'] for row in response.json()}==visible
        assert {active,finished}<=ids(user)
        assert not {active,finished} & ids(stranger)
        assert not {active,finished} & ids(reader)
        index=user.get(base+'/v1/projects?per_page=2',timeout=10)
        catalog=index.json()
        assert sum(v['id']==-1 for v in catalog)==1
        assert int(index.headers['x-pagination-result-count'])==sum(r['id']>=-1 for r in catalog)
        assert any(p['id']==-1 for p in req('/projects?per_page=2',who=user)['items'])
        print('PASS',era, 'scope, saved-filter page accounting, favorite collection and v1/v2 views',flush=True)

    for project, active, finished in history:
        check(owner,project,active,finished,'reread')

    if not write:
        return
    rust=bool(history)
    project='/projects/'+str(req('/projects',dict(title='收藏夹测试'),status=201)['id'])
    req(project+'/users',dict(username='editor',permission=1),status=201)
    def create(done):
        row=req(project+'/tasks',dict(title='个人收藏',is_favorite=True),status=201)
        route='/tasks/'+str(row['id'])
        if not req(route)['is_favorite']:
            req(route,replace('is_favorite',True),'PATCH')
        if done:
            req(route,replace('done',True),'PATCH')
        return row['id']
    active,finished=create(False),create(True)
    check(owner,project,active,finished,'write')
    assert active not in ids(editor)
    req('/tasks/'+str(active),replace('is_favorite',True),'PATCH',editor)
    assert active in ids(editor)
    req(project+'/users/editor',method='DELETE',status=204)
    if rust:
        for path in ['/tasks','/views/-1/tasks','/views/-2/tasks','/views/-3/tasks']:
            assert active not in ids(editor,path)
        req(url,replace('title','应当拒绝'),'PATCH',status=(403,404))
        req(url+'/tasks',dict(title='不可新建'),status=(403,404))
        req(url+'/views/-4/tasks',status=404)
        for n in (1,2):
            r=owner.get(base+'/v2/projects?per_page=2&page='+str(n),headers={'X-Astering-Catalog':'paged'},timeout=10)
            items=r.json()['items']
            assert len([p for p in items if p['id']==-1])==int(n==1)
            assert len([p for p in items if p['id']!=-1])<=2
        print('PASS lost grants, read-only virtual project, invalid view and bounded desktop paging', flush=True)
    history.append((project,active,finished))


if __name__=='__main__':
    rehearse(exercise)
