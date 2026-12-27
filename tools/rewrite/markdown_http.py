"""GFM HTTP and persisted editor HTML on disposable .81 → Rust → .81 boots."""
from dataclasses import dataclass
import json
import re
from time import monotonic, sleep

import requests

from record_formats import Markup
from restore import created, out, psql
from roundtrip import clients, rehearse


FORMAT = '?format=markdown'
HEADER = 'markdown'
KEYS = {'projects': 'description', 'labels': 'description', 'teams': 'description',
        'saved_filters': 'description', 'tasks': 'description',
        'task_comments': 'comment', 'project_announcements': 'content'}


def replace(key, text):
    return [dict(op='replace', path='/'+key, value=text)]


def strong(text):
    return f'<p><strong>{text}</strong></p>'


def mention(name):
    return f'<mention-user data-id="{name}" data-label="{name}">@{name}</mention-user>'


def by_id(items, key):
    found, = [item for item in items if item['id'] == key]
    return found


@dataclass(frozen=True)
class Record:
    table: str
    key: int
    path: str
    html: str
    markdown: str

    @property
    def field(self):
        return KEYS[self.table]


def persisted(records):
    """Compare only our synthetic keys. xmin catches rewrites even to the same value."""
    db, = created
    queries = []
    for table, field in KEYS.items():
        ids = [row.key for row in records if row.table == table]
        assert ids and all(type(key) is int and key > 0 for key in ids)
        pk = 'project_id' if table == 'project_announcements' else 'id'
        chosen = ','.join(map(str, ids))
        queries.append(f"""
            SELECT json_build_array('{table}', (SELECT count(*) FROM {table}),
                   {pk}, xmin::text, {field})::text FROM {table}
            WHERE {pk} IN ({chosen}) ORDER BY {pk};
        """)
    result = out(*psql, db, '-c', ''.join(queries))
    rows = [json.loads(line) for line in result.splitlines()]
    assert len(rows) == len(records)
    assert {(t, k): html for t, _, k, _, html in rows} == {
        (r.table, r.key): r.html for r in records}
    return rows


class Scenario:
    def __init__(self, base, candidate):
        self.candidate = candidate
        self.routes = []
        self.base = base + '/v2'
        _, self.owner, self.reader, self.editor, self.visitor = clients(base)
        self.records = []

    def req(self, path, body=None, method=None, *, actor=None, header=None, status=200):
        method = method or ('POST' if body is not None else 'GET')
        headers = {}
        if header is not None:
            headers['X-Vikunja-Format'] = header
        if method == 'PATCH':
            patch = 'json-patch' if isinstance(body, list) else 'merge-patch'
            headers['Content-Type'] = f'application/{patch}+json'
        response = (actor or self.owner).request(method, self.base+path, json=body,
                    headers=headers, allow_redirects=False, timeout=12)
        # Keep payloads, response bodies, IDs and credentials out of evidence logs.
        assert response.status_code == status, (method, path.split('/')[1].split('?')[0],
                                                status, response.status_code)
        if status == 304:
            assert not response.content
        if response.content:
            return response.json()

    def verify(self, row):
        assert self.req(row.path)[row.field] == row.html, (row.table, 'HTML')
        expected = row.markdown
        if expected == GFM:
            expected = gfm_markdown(self.candidate)
        assert self.req(row.path+FORMAT)[row.field] == expected, (row.table, 'query')
        assert self.req(row.path, header=HEADER)[row.field] == expected, (row.table, 'header')

    def save(self, *args):
        row = Record(*args)
        self.verify(row)
        self.records.append(row)
        return row

    def resource(self, table, path, body, text):
        field = KEYS[table]
        announcement = field == 'content'
        initial = {**body, field: '**初稿**'}
        if announcement:
            data = self.req(path+FORMAT, dict(initial, revision=0), 'PUT')
            key = self.pid
            url = path
            assert data['revision'] == 1
        else:
            self.routes.append((path, initial, 'POST'))
            data = self.req(path+FORMAT, initial, status=201)
            key = data['id']
            url = ('/tasks' if table == 'tasks' else path)+'/'+str(key)
        for plain in ('name', 'title'):
            if plain in body:
                assert data[plain] == body[plain], (table, plain)
        assert data[field] == '**初稿**', table
        assert self.req(url)[field] == strong('初稿'), table

        update = {**body, field: '**修订**'}
        if announcement:
            update.update(revision=1, content='**提醒** @reader\n\n- [x] 起步\n- [ ] 第二')
        if table == 'tasks':
            update['project_id'] = self.pid
            self.index = data['index']
        self.routes.extend([(url, None, 'GET'), (url, update, 'PUT'),
                            (url, replace(field, '**拒绝**'), 'PATCH')])
        edited = self.req(url, update, 'PUT', header=HEADER)[field]
        stored = self.req(url+'?format=html')[field]
        if announcement:
            separator = '\n\n' if self.candidate else '\n'
            assert edited == '**提醒** @reader\n\n- 起步'+separator+'- 第二'
            assert '<strong>提醒</strong> @reader' in stored
            assert 'mention-user' not in stored and 'data-checked' not in stored
        else:
            assert edited == '**修订**' and stored == strong('修订'), table

        # AutoPatch drops the query during its internal GET and PUT.
        literal = '**原文**'
        assert self.req(url+FORMAT, {field: literal}, 'PATCH')[field] == literal, table
        assert self.req(url)[field] == literal, table
        edit = replace(field, '**一校**')
        assert self.req(url+'?format=invalid', edit, 'PATCH', header=HEADER)[field] == '**一校**', table
        assert self.req(url)[field] == strong('一校'), table
        md = f'**{text}**'
        final = self.req(url, {field: md}, 'PATCH', header=HEADER)
        assert final[field] == md, table
        if announcement:
            assert final['revision'] == 5
        row = self.save(table, key, url, strong(text), md)
        if table in ('projects', 'labels', 'teams', 'task_comments'):
            self.routes.append((path, None, 'GET'))
            listing = path+'?per_page=100'
            for query, expected in [('&format=markdown', md), ('', row.html)]:
                items = self.req(listing+query)['items']
                assert by_id(items, key)[field] == expected, (table, 'list')
        if table == 'saved_filters':
            assert self.req(f'/projects/{-1-key}'+FORMAT)[field] == md
        print('PASS', table, 'create, stored HTML, PUT, query-only PATCH, both PATCH media', flush=True)
        return row

    def bulk(self):
        source = [dict(title='**甲**', description='**甲**'), dict(title='**乙**', description='**乙**')]
        path = self.tasks+'/bulk'
        rows = self.req(path+FORMAT, dict(tasks=source), status=201)['tasks']
        assert [(t['title'], t['description']) for t in rows] == [('**甲**', '**甲**'), ('**乙**', '**乙**')]
        first, second = [t['id'] for t in rows]
        for key, text in [(first, '甲'), (second, '乙')]:
            assert self.req(f'/tasks/{key}')['description'] == strong(text)
        payload = dict(task_ids=[second, first, second], fields=['priority'],
                       values=dict(description='**待定**', priority=3))
        untouched = self.req('/tasks/bulk', payload, 'PUT', header=HEADER, actor=self.editor)
        assert untouched['values']['description'] == '**待定**'
        assert [(t['id'], t['description']) for t in untouched['tasks']] == [
            (second, '**乙**'), (first, '**甲**')]
        for key, text in [(first, '甲'), (second, '乙')]:
            stored = self.req(f'/tasks/{key}')
            assert stored['priority'] == 3 and stored['description'] == strong(text)
        update = dict(payload, fields=['description'], values=dict(description='**复核**'))
        self.routes.extend([(path, dict(tasks=source), 'POST'), ('/tasks/bulk', update, 'PUT')])
        result = self.req('/tasks/bulk'+FORMAT, update, 'PUT', actor=self.editor)
        assert result['values']['description'] == '**复核**'
        assert [(t['id'], t['description']) for t in result['tasks']] == [
            (second, '**复核**'), (first, '**复核**')]
        for key in (first, second):
            self.save('tasks', key, f'/tasks/{key}', strong('复核'), '**复核**')
        print('PASS bulk creation, field mask, values, ordered deduplication and storage', flush=True)
        return first, second

    def expanded(self, root, child, comment, label):
        self.req(root.path+'/relations', dict(other_task_id=child, relation_kind='subtask'), status=201)
        self.req(root.path+'/labels', dict(label_id=label.key), status=201)
        project = self.req(self.project)
        views = {v['view_kind']: self.project+'/views/'+str(v['id']) for v in project['views']}
        single = [root.path, self.tasks+'/by-index/'+str(self.index)]
        pages = [self.tasks, f'/tasks?filter=project_id%20%3D%20{self.pid}',
                 views['list']+'/tasks', views['kanban']+'/buckets/tasks']
        self.routes.extend((route.split('?')[0], None, 'GET') for route in single[1:]+pages)
        for route in single+pages:
            query = route+('&' if '?' in route else '?')+'expand=comments&expand=subtasks'
            for md in (True, False):
                data = self.req(query+('&format=markdown' if md else ''), actor=self.reader)
                if route in single:
                    item = data
                else:
                    rows = data['items']
                    if route.endswith('/buckets/tasks'):
                        rows = [t for bucket in rows for t in (bucket.get('tasks') or [])]
                    item = by_id(rows, root.key)
                    assert by_id(rows, child)['description'] == ('**复核**' if md else strong('复核'))
                assert item['id'] == root.key
                assert item['description'] == (root.markdown if md else root.html)
                assert by_id(item['comments'], comment.key)['comment'] == (comment.markdown if md else comment.html)
                linked = by_id(item['related_tasks']['subtask'], child)
                assert linked['description'] == ('**复核**' if md else strong('复核'))
                assert by_id(item['labels'], label.key)['description'] == label.html
        print('PASS task, by-index, global, project, view and bucket expansions, nested label HTML', flush=True)

    def mentions(self):
        md = ('@reader. @reader @visitor @missing 邮件x@reader @Reader '
              '`@editor` [@editor](https://docs.example.test/)')
        task = self.req(self.tasks+FORMAT, dict(title='提及', description=md), status=201)
        assert task['description'] == md
        path = f"/tasks/{task['id']}"
        html = self.req(path)['description']
        expected = f"{mention('reader')}. {mention('reader')} {mention('visitor')}"
        assert html.startswith(f'<p>{expected} @missing 邮件x@reader @Reader <code>@editor</code> ')
        assert html.count('<mention-user') == 3 and '>@editor</a>' in html
        self.save('tasks', task['id'], path, html, md)
        text = '@editor @editor @visitor `@reader`'
        comment = self.req(path+'/comments', dict(comment=text), header=HEADER, status=201)
        assert comment['comment'] == text
        expected = f"{mention('editor')} {mention('editor')} {mention('visitor')} <code>@reader</code>"
        self.save('task_comments', comment['id'], path+'/comments/'+str(comment['id']), f'<p>{expected}</p>', text)

        # The Go listeners are asynchronous. Inspect only the two new subjects.
        db, = created
        assert all(type(key) is int and key > 0 for key in (self.pid, task['id'], comment['id']))
        sql = f"""
            SELECT n.name,u.username FROM notifications n JOIN users u ON n.notifiable_id=u.id
            WHERE n.project_id={self.pid} AND
            ((n.name='task.mentioned' AND n.subject_id={task['id']}) OR
             (n.name='task.comment' AND n.subject_id={comment['id']})) ORDER BY 1,2
        """
        deadline = monotonic()+8
        while monotonic()<deadline:
            notices = out(*psql, db, '-c', sql).splitlines()
            if len(notices) >= 2:
                break
            sleep(.12)
        assert notices == ['task.comment|editor', 'task.mentioned|reader']
        print('PASS mention boundaries, links, code, duplicates and two authorized notifications', flush=True)

    def gfm(self):
        def create(text):
            task = self.req(self.tasks+FORMAT, dict(title='格式样例', description=text), status=201)
            path = f"/tasks/{task['id']}"
            raw = self.req(path)['description']
            assert self.req(path+FORMAT)['description'] == task['description']
            return path, task['id'], raw, task['description']

        path, key, html, md = create(GFM)
        check_gfm(html, md, self.candidate)
        self.save('tasks', key, path, html, GFM)
        path, key, html, md = create('- [x] 起步\n- [ ] 第二')
        assert md == '- [x] 起步\n- [ ] 第二'
        assert html.count('data-type="taskItem"') == 2
        assert 'data-checked="true"' in html and 'data-checked="false"' in html
        self.save('tasks', key, path, html, md)

        # Ordinary HTML remains the default. A Markdown GET alone must not rewrite it.
        old = '<p>精<u>雪</u> <strong>粗</strong></p>'
        task = self.req(self.tasks, dict(title='旧稿', description=old), status=201)
        path = f"/tasks/{task['id']}"
        assert self.req(path+FORMAT)['description'] == '精雪 **粗**'
        assert self.req(path)['description'] == old
        result = self.req(path, replace('title', '新稿'), 'PATCH', header=HEADER)
        assert result['description'] == '精雪 **粗**'
        expected = old if self.candidate else '<p>精雪 <strong>粗</strong></p>'
        assert self.req(path)['description'] == expected

        # TipTap's data-checked takes precedence over stale DOM checkbox chrome.
        editor = ('<ul data-type="taskList"><li data-type="taskItem" data-checked="true">'
                  '<label><input type="checkbox"><span></span></label>'
                  '<div><p>起步</p></div></li></ul>')
        self.req(path+'?format=html', dict(description=editor, project_id=self.pid, title='勾选'), 'PUT')
        html = self.req(path)['description']
        assert 'data-checked="true"' in html
        self.save('tasks', task['id'], path, html, '- [x] 起步')
        print('PASS GFM, nested checklist, TipTap editor, default HTML and title-only PATCH', flush=True)

    def tags(self, path):
        def read(md, tag=None, actor=None):
            headers = {'X-Vikunja-Format': HEADER} if md else {}
            if tag:
                headers['If-None-Match'] = tag
            client = actor or self.owner
            return client.get(self.base+path, headers=headers, timeout=12, allow_redirects=False)

        html, markdown = read(False), read(True)
        assert html.status_code == markdown.status_code == 200 and html.content != markdown.content
        tag, md_tag = html.headers.get('ETag'), markdown.headers.get('ETag')
        assert read(True, md_tag or '"missing"', self.visitor).status_code == 403
        if not self.candidate and path == self.project:
            assert tag is None and md_tag is None
            assert read(True, '"missing"').status_code == read(False, '"missing"').status_code == 200
            return
        assert tag and md_tag, path.split('/')[1]
        for md, current in [(False, tag), (True, md_tag)]:
            cached = read(md, current)
            assert cached.status_code == 304 and not cached.content
        by_query = self.owner.get(self.base+path+FORMAT, headers={'If-None-Match': md_tag},
                                  timeout=12, allow_redirects=False)
        assert by_query.status_code == 304 and not by_query.content
        if self.candidate:
            for response in (html, markdown):
                assert 'x-vikunja-format' in response.headers['Vary'].lower()
        if self.candidate or path.endswith('/announcement'):
            assert md_tag != tag
            assert read(True, tag).status_code == read(False, md_tag).status_code == 200
        else:
            assert md_tag == tag
            assert read(True, tag).status_code == read(False, md_tag).status_code == 304

    def failures(self, root, pair):
        def snapshot():
            db, = created
            assert type(self.pid) is int and self.pid > 0
            sql = f'SELECT count(*) FROM notifications WHERE project_id={self.pid}'
            return persisted(self.records), out(*psql, db, '-c', sql)

        before = snapshot()
        route = root.path
        for query, header, expected in [
            ('?format=html&format=markdown', None, root.html),
            ('?format=markdown&format=html', None, root.markdown),
            ('?format=html', HEADER, root.markdown),
            ('?format=markdown', 'html', root.markdown),
            ('?format=', None, root.html),
            ('', 'Markdown', root.html),
        ]:
            assert self.req(route+query, header=header)['description'] == expected
        with requests.Session() as anonymous:
            anonymous.trust_env = False
            assert len({(method, path) for path, _, method in self.routes}) == 38
            for path, body, method in self.routes:
                self.req(path, body, method, header=HEADER, actor=anonymous, status=401)
                if method != 'PATCH':
                    self.req(path+'?format=Markdown', body, method, header=HEADER, status=422)
            for record in self.records[:len(KEYS)]:
                path, field = record.path, record.field
                self.req(path+FORMAT, actor=self.visitor, status=403)
                self.req(path, replace(field, '**越权**'), 'PATCH', actor=self.visitor,
                         header=HEADER, status=403)
            self.req(self.tasks+FORMAT, dict(title='匿名', description='@reader'), actor=anonymous, status=401)
        self.req(route, replace('description', '**越权**'), 'PATCH', header=HEADER, actor=self.reader, status=403)
        self.req(route+'/comments'+FORMAT, dict(comment=''), status=422)
        self.req(self.project+'/announcement'+FORMAT,
                 dict(title='过期', revision=0, content='**过期**'), 'PUT', status=409)
        self.req(self.tasks+'?format=bad', dict(title='错误格式', description='**失败**'), status=422)
        self.req(self.tasks+'/bulk'+FORMAT, dict(tasks=[
            dict(title='应回滚', description='@reader'), dict(title='')]), status=422)
        update = dict(task_ids=list(pair), fields=['description'], values=dict(description='**拒绝** @editor'))
        self.req('/tasks/bulk'+FORMAT, update, 'PUT', actor=self.reader, status=403)
        invalid = self.req('/tasks/bulk'+FORMAT, dict(update, fields=['bad']), 'PUT', status=400)
        assert invalid['code'] == 4027
        assert snapshot() == before
        print('PASS 38 unauthorized calls, 31 invalid formats, 403/409/422, stable rows and notifications', flush=True)
        for record in self.records[:len(KEYS)]:
            self.req(record.path, {record.field: record.markdown}, 'PATCH', header=HEADER, status=304)
        assert snapshot() == before
        print('PASS seven unchanged PATCH requests returned 304 without rewriting SQL rows', flush=True)

    def run(self, suffix):
        title = f'**样例{suffix}**'
        project = self.resource('projects', '/projects', dict(title=title, parent_project_id=9), '项目')
        self.project, self.pid = project.path, project.key
        self.tasks = self.project+'/tasks'
        self.resource('teams', '/teams', dict(name=title), '团队')
        label = self.resource('labels', '/labels', dict(title=title), '标签')
        rule = dict(filter='project_id = 9 && done = false', sort_by=['id'], order_by=['desc'])
        self.resource('saved_filters', '/filters', dict(title=title, filters=rule), '筛选')
        root = self.resource('tasks', self.tasks, dict(title=title), '任务')
        comment = self.resource('task_comments', root.path+'/comments', {}, '评论')
        self.resource('project_announcements', self.project+'/announcement', dict(title=title), '公告')
        pair = self.bulk()
        self.expanded(root, pair[0], comment, label)
        self.mentions()
        self.gfm()
        for record in self.records[:len(KEYS)]:
            self.tags(record.path)
        print('PASS seven conditional GETs, HTML vs Markdown cache validation', flush=True)
        self.failures(root, pair)
        return self.records


GFM = """## 观察

**雪** ~~旧~~ *斜体* [文档](https://docs.example.test/ice?a=1&b=2)

- [x] 起步
- [ ] 第二
  - [x] 第三

| 日 | 状态 |
| :-- | --: |
| 甲 | 好 |

```rs
hello & world
```

> 语句

<span>嵌入</span>"""


def gfm_markdown(candidate):
    text = GFM.replace('<span>嵌入</span>', '嵌入')
    text = text.replace('| :-- | --: |\n| 甲 | 好 |', '|---|----|\n| 甲 | 好  |')
    if not candidate:
        text = text.replace('第二\n  -', '第二\n  \n  -')
    return text


def check_gfm(html, md, candidate):
    parsed = Markup(html)
    assert {'h2','strong','del','em','a','blockquote','table','th','td','pre','code'} <= set(parsed.tags)
    assert 'span' not in parsed.tags and '嵌入' in html
    assert parsed.attributes['a', 'href'] == 'https://docs.example.test/ice?a=1&b=2'
    assert html.count('data-type="taskList"') == 2
    assert html.count('data-type="taskItem"') == 3
    assert re.findall('data-checked="(true|false)"', html) == ['true', 'false', 'true']
    assert parsed.attributes['code', 'class'] == 'language-rs'
    assert md == gfm_markdown(candidate)


def versions(rows):
    return [(table, key, version) for table, _, key, version, _ in rows]


def exercise(base, history, write):
    scenario = Scenario(base, bool(history) and write)
    for records, original in history:
        for record in records:
            scenario.verify(record)
        assert versions(persisted(records)) == original
        print('PASS unchanged HTML, SQL versions and Markdown reread of', len(records), 'records', flush=True)
    if write:
        records = scenario.run(len(history))
        for prior, original in history:
            assert versions(persisted(prior)) == original
        history.append((records, versions(persisted(records))))


if __name__ == '__main__':
    rehearse(exercise)
