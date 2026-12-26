"""Verify optimistic versions can be carried across .81, Rust and rollback."""
from roundtrip import clients, rehearse


def exercise(base, previous, keep):
    req, owner, reader, editor, stranger = clients(base)
    def path(v):
        return '/projects/9/views/'+str(v)+'/task-order'
    probes = [(61,0),(63,0),(64,46),(64,47)]
    reads=[]
    for v,b in probes:
        url=path(v)+'?bucket_id='+str(b)
        page=req(url,who=reader)
        assert page['per_page']==25 and page['manual_order']
        assert page['previous_task_id']==page['next_task_id']==0
        assert req(url+'&page=2')['previous_task_id']==page['items'][-1]['id']
        page.pop('$schema',None)
        reads.append(page)
    if previous:
        for i,(before,after) in enumerate(zip(previous[-1],reads)):
            assert before['order_version']==after['order_version'],(probes[i],before['order_version'],after['order_version'])
            assert before==after, (probes[i],[k for k in before if before[k]!=after[k]])
    if not keep:
        return
    req(path(64),status=400)
    req(path(62),status=400)
    req(path(64)+'?bucket_id=49',status=404)
    req(path(63),who=stranger,status=(403,404))
    req(path(63)+'?bucket_id=46',status=400)
    for i,(v,b) in enumerate(probes):
        if i==3:
            continue
        page=reads[i]
        ids=[t['id'] for t in page['items']]
        data=dict(bucket_id=b,task_ids=ids[-2:][::-1],after_task_id=0,before_task_id=ids[0],order_version=page['order_version'])
        req(path(v),data,who=reader,status=403)
        req(path(v),dict(data,task_ids=[ids[0],ids[0]]),status=400)
        req(path(v),dict(data,before_task_id=ids[1]),status=409)
        result=req(path(v),data,who=editor)
        assert result['manual_order_saved'] and result['verified']
        req(path(v),data,status=409)
        now=req(path(v)+'?bucket_id='+str(b))
        assert result['order_version']==now['order_version']
        assert [x['id'] for x in now['items']]==ids[-2:][::-1]+ids[:-2]
    pages=[]
    for v,b in probes:
        page=req(path(v)+'?bucket_id='+str(b))
        page.pop('$schema',None)
        pages.append(page)
    previous.append(pages)


if __name__ == '__main__':
    rehearse(exercise)
