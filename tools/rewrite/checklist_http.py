"""Nested TipTap tasks and comment bodies, including changes between servers."""
from html.parser import HTMLParser
from roundtrip import clients, rehearse


BODY = (
    '<ul data-type="taskList"><li data-type="taskItem" data-task-id="_A97Y-1k" data-checked="true">'
    '<label><input type="checkbox" checked="checked"><span></span></label><div><p>复核</p>'
    '<ul data-type="taskList"><li data-type="taskItem" data-task-id="B-1782b7" data-checked="false">'
    '<label><input type="checkbox"><span></span></label><div><p>核对坐标</p></div></li></ul></div></li></ul>'
)


class Stages(HTMLParser):
    def __init__(self):
        super().__init__()
        self.items = []
        self.level = 0

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == 'ul':
            assert values.get('data-type') == 'taskList'
            self.level += 1
        if tag == 'li':
            assert values.get('data-type') == 'taskItem'
            self.items.append((self.level, values.get('data-task-id'), values.get('data-checked')))

    def handle_endtag(self, tag):
        if tag == 'ul':
            self.level -= 1


def check(value, parent='true', child='false'):
    parsed = Stages()
    parsed.feed(value)
    parsed.close()
    assert parsed.items == [(1, '_A97Y-1k', parent), (2, 'B-1782b7', child)], parsed.items
    assert parsed.level == 0 and '复核' in value and '核对坐标' in value


def exercise(base, history, write):
    req, owner, reader, editor, stranger = clients(base)
    for route, comment in history:
        check(req(route, who=reader)['description'], child='true')
        check(req(comment, who=reader)['comment'])
        req(route, who=stranger, status=(403, 404))
        req(comment, who=stranger, status=(403, 404))
    if not write:
        return
    record = req('/projects/9/tasks', dict(title='嵌套校验', description=BODY), status=201)
    route = '/tasks/' + str(record['id'])
    before = req(route, who=editor)['description']
    check(before)
    updated = before.replace('data-checked="false"', 'data-checked="true"')
    patch = [dict(op='test', path='/description', value=before),
             dict(op='replace', path='/description', value=updated)]
    req(route, patch, 'PATCH', reader, 403)
    req(route, patch, 'PATCH', editor)
    req(route, patch, 'PATCH', editor, 409 if history else 422)
    check(req(route)['description'], child='true')
    comments = route + '/comments'
    reply = req(comments, dict(comment=BODY), who=editor, status=201)
    comment = comments + '/' + str(reply['id'])
    check(req(comment)['comment'])
    history.append((route, comment))


if __name__ == '__main__':
    rehearse(exercise)
