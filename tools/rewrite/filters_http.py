"""Owner-only projections, membership, default views and downgrade compatibility."""
from roundtrip import clients, rehearse


def exercise(base, history, write):
    req, owner, reader, editor, stranger = clients(base)

    def verify(fixture):
        path, project, expected, title = fixture
        for actor in [reader, editor, stranger]:
            req(path, who=actor, status=403)
            req(project, who=actor, status=403)
            req(project + '/tasks', who=actor, status=403)
            req(project + '/views', who=actor, status=403)
            req(path, method='DELETE', who=actor, status=403)
        obj = req(path)
        assert obj['owner']['username'] == 'mapper' and obj['max_permission'] == 2
        assert obj['title'] == title and obj['is_favorite']
        assert req(project)['id'] == -obj['id']-1
        assert [x['id'] for x in req(project + '/tasks')['items']] == expected
        views = req(project + '/views')['items']
        assert [v['view_kind'] for v in views] == ['list', 'gantt', 'table', 'kanban']
        for view in views:
            route = project + '/views/' + str(view['id'])
            req(route, who=stranger, status=403)
            if view['view_kind'] == 'kanban':
                api = route + '/buckets/tasks'
                lanes = req(api)['items']
                ids = [t['id'] for lane in lanes for t in (lane.get('tasks') or [])]
                assert sorted(ids) == sorted(expected), (ids, expected)
                req(api, who=reader, status=403)
            else:
                found = req(route + '/tasks')
                assert sorted(t['id'] for t in found['items']) == sorted(expected)
        print('four filtered views and three negative actors passed', flush=True)

    for fixture in history:
        verify(fixture)
    if not write:
        for path, _, _, _ in history:
            req(path, method='DELETE', status=204)
            req(path, status=404)
        return
    title = '观测日志 ' + str(len(history))
    rule = dict(filter='project_id = 9 && done = false', sort_by=['id'], order_by=['desc'])
    fields = dict(title=title, description='<p>现场记录</p>', filters=rule, is_favorite=True)
    obj = req('/filters', fields, status=201)
    path = '/filters/' + str(obj['id'])
    project = '/projects/' + str(-1-obj['id'])
    req(path, fields, 'PUT', who=reader, status=403)
    req(path, fields, 'PUT')
    req(path, [{'op': 'replace', 'path': '/title', 'value': title+' · v2'}], 'PATCH')
    expected = sorted([t['id'] for t in req('/projects/9/tasks')['items'] if not t['done']], reverse=True)
    assert expected
    if history:
        req(path, [{'op': 'test', 'path': '/title', 'value': title},
                   {'op': 'replace', 'path': '/title', 'value': 'stale'}], 'PATCH', status=409)
        req(path, [{'op': 'replace', 'path': '/owner/id', 'value': 2}], 'PATCH', status=422)
        req('/filters', {**fields, 'filters': {'filter':'unknown = test'}}, status=400)
        default = req('/projects/-5/tasks')
        assert default['total'] == 0
        # A filter expression cannot widen the set of visible projects, even
        # if a private task changes after the view was first calculated.
        hidden = req('/projects', {'title':'Invisible'}, who=stranger, status=201)
        task = req('/projects/'+str(hidden['id'])+'/tasks', {'title':'Secret'}, who=stranger, status=201)
        mask = 'id = '+str(task['id'])+' || (project_id = 9 && done = false)'
        req(path, {**fields, 'filters': {**rule,'filter':mask}}, 'PUT')
        assert [x['id'] for x in req(project+'/tasks')['items']] == expected
        req(path, {**fields, 'title':title+' · v2'}, 'PUT')
        date = req('/filters', {**fields, 'filters': {'filter':"created >= 'now/d' && created < 'now/d+1d'"}}, status=201)
        req('/projects/'+str(-date['id']-1)+'/tasks?per_page=1')
        req('/filters/'+str(date['id']), method='DELETE', status=204)
    fixture = (path, project, expected, title+' · v2')
    verify(fixture)
    history.append(fixture)


if __name__ == '__main__':
    rehearse(exercise)
