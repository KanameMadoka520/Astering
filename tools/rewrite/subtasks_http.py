"""Old and new endpoints must paginate roots and never traverse unreadable nodes."""
from urllib.parse import urlencode

from roundtrip import clients, rehearse


def exercise(base, history, write):
    req, owner, reader, editor, stranger = clients(base)
    if not history:
        def project(name, parent=0):
            return req('/projects', dict(title=name, parent_project_id=parent), status=201)
        def task(project, name):
            return req(f"/projects/{project['id']}/tasks", dict(title=name), status=201)['id']
        def link(parent, child):
            req(f'/tasks/{parent}/relations', dict(other_task_id=child, relation_kind='subtask'), status=201)
        shared = project('Root project',9)
        private = project('Unshared')
        side = project('Companion',9)
        root, child, deeper, other, orphan = [task(shared,'scope '+n) for n in ('root','key step','detail','second','orphan')]
        hidden = task(private,'private bridge')
        visible = task(side,'cross-project child')
        leaf = task(side,'grandchild')
        for a,b in [(root,child),(child,deeper),(root,hidden),(hidden,orphan),(root,visible),(visible,leaf)]:
            link(a,b)
        view = next(v for v in shared['views'] if v['view_kind']=='list')
        history.append((shared['id'],view['id'],root,child,deeper,other,orphan,hidden,visible,leaf))
    pid,view,root,child,deeper,other,orphan,hidden,visible,leaf=history[0]
    project=f'/projects/{pid}'
    def page(first, more, total, *, who=reader, index=1, path=project+'/tasks', expand=True, **extra):
        params=dict(sort_by='id',page=index,per_page=1,**extra)
        if expand:
            params['expand']=['subtasks','buckets']
        result=req(path+'?'+urlencode(params,doseq=True),who=who)
        rows=result.get('items') or []
        found=[t['id'] for t in rows]
        assert result['total']==total and result['total_pages']==total, (index,found,result['total'],total)
        assert found[:1]==first and sorted(found[1:])==sorted(more),(found,first,more)
        assert len(found)==len(set(found))
        if who is reader:
            for t in rows:
                assert t['id']!=hidden
                assert all(link['id']!=hidden for tasks in (t.get('related_tasks') or {}).values() for link in tasks)
    full=[child,deeper,visible,leaf]
    page([root],full,3)
    page([root],full,3,path=f'{project}/views/{view}/tasks')
    page([root],full+[hidden,orphan],3,who=owner)
    page([root],[],5,expand=False)
    page([other],[],3,index=2)
    page([orphan],[],3,index=3)
    page([],[],3,index=4)
    page([root],full,1,q='scope root')
    page([child],[deeper],1,q='key step')
    page([child],[deeper],1,filter=f'id = {child}')
    page([root],full,3,path='/tasks',filter=f'project_id = {pid}')
    req(project+'/tasks?expand=subtasks',who=stranger,status=403)
    print('PASS matching roots, nested and external children, inaccessible bridge, count and pagination',flush=True)


if __name__ == '__main__':
    rehearse(exercise)
