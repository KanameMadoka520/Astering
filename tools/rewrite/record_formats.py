"""Rich text, Unicode dimensions and recovery via the .81 HTTP application."""
from html.parser import HTMLParser
from roundtrip import clients, rehearse
from shared_records import replace

PARAGRAPH = '<p>观测 <strong>雪线</strong> <a href="https://docs.example.test/ice">资料</a></p>'
TABLE = '<table><tbody><tr><th colspan="2">星轨</th></tr></tbody></table>'
UNSUPPORTED = '<script>drop()</script><a href="javascript:drop()">旧链接</a><p onclick="drop()">保留</p>'
EMOJI = '🌒' * 20


class Markup(HTMLParser):
    def __init__(self, value):
        super().__init__()
        self.tags = []
        self.attributes = {}
        self.feed(value)
        self.close()

    def handle_starttag(self, name, attrs):
        self.tags.append(name)
        for key, value in attrs:
            self.attributes[name, key] = value


def check_html(value, table=False):
    parsed = Markup(value)
    assert '雪线' in value and 'strong' in parsed.tags, parsed.tags
    assert parsed.attributes.get(('a', 'href')) == 'https://docs.example.test/ice', value
    assert 'drop()' not in value and '保留' in value, value
    if table:
        assert parsed.attributes.get(('th','colspan')) == '2', value


def exercise(base, previous, write):
    req, _, reader, editor, _ = clients(base)
    for route, label, comment, paths, persisted in previous:
        now = (req(route,who=reader)['content'], req(label)['description'], req(comment,who=reader)['comment'])
        assert now == persisted
        for path in paths:
            assert [v['username'] for v in req(path,who=reader)[EMOJI]] == ['editor']
    if not write:
        return
    rust = bool(previous)
    project = '/projects/'+str(req('/projects',dict(title='归档边界',parent_project_id=9),status=201)['id'])
    task = '/tasks/'+str(req(project+'/tasks',dict(title='校对数据'),status=201)['id'])
    route = project+'/announcement'
    title = '航'*160
    req(route,dict(title='  远征  ',content=PARAGRAPH,revision=0),'PUT')
    assert req(route)['title']=='远征'
    patch = replace('title',title)+replace('content',TABLE+PARAGRAPH+UNSUPPORTED)
    result = req(route,patch,'PATCH')
    assert result['title']==title and result['revision']==2
    check_html(result['content'],table=True)
    req(route,dict(title='旧稿',revision=1),'PUT',editor,409)
    if rust:
        for field,value in [('title',title+'星'),('content','界'*21846)]:
            req(route,replace(field,value),'PATCH',status=422)
    assert req(route,who=reader)['revision']==2
    print('PASS Unicode notice, accessible table, safe link and conflicting edits',flush=True)

    tag = '图'*250
    label = '/labels/'+str(req('/labels',dict(title=tag,hex_color='#172632'),status=201)['id'])
    assert req(label)['title']==tag and req(label)['hex_color']=='172632'
    req(label,replace('description',PARAGRAPH+UNSUPPORTED),'PATCH')
    comment = task+'/comments/'+str(req(task+'/comments',dict(comment=PARAGRAPH),status=201)['id'])
    req(comment,replace('comment',PARAGRAPH+UNSUPPORTED),'PATCH')
    if rust:
        check_html(req(label)['description'])
        check_html(req(comment)['comment'])
        for path,key,value in [(label,'title',tag+'图'),(label,'hex_color','#Q0'),(comment,'comment','  ')]:
            req(path,replace(key,value),'PATCH',status=422)
        req(task+'/comments',dict(comment=' '),status=422)
    print('PASS label & discussion text, invalid edits did not erase previous records',flush=True)

    paths = [task+'/reactions', '/comments/'+comment.split('/')[-1]+'/reactions']
    for path in paths:
        for _ in range(2):
            req(path,dict(value=EMOJI),who=editor,status=201)
        if rust:
            for value in ['',EMOJI+'星']:
                req(path,dict(value=value),who=editor,status=422)
                req(path+'/delete',dict(value=value),who=editor,status=422)
        req(path+'/delete',dict(value=EMOJI))
        assert [v['username'] for v in req(path)[EMOJI]]==['editor']
    persisted = (req(route)['content'],req(label)['description'],req(comment)['comment'])
    print('PASS author-specific, idempotent UTF reactions. HTML cleaned:', ['drop()' not in v for v in persisted],flush=True)
    previous.append((route,label,comment,paths,persisted))


if __name__ == '__main__':
    rehearse(exercise)
