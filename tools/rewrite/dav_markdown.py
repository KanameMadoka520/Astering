"""Cross-check .81 and Rust on disposable calendar records and a separate file tree."""
from html.parser import HTMLParser
import json
import os
import runpy

import restore
from roundtrip import rehearse

dav = runpy.run_path(str(restore.ROOT / 'server/crates/app/src/dav/interop.py'))
cases = {
    'bold': 'Hello **world**',
    'ampersand': 'Test **你好** & text\n\nMore',
    'headings': '#### 小节\n\n1. first\n2. next',
    'list': '- first\n- second',
    'checklist': '- [x] 已完成\n- [ ] 待办',
    'quote': '> line\n>\n> **second**',
    'code': '```rust\nlet a = 1;\n```',
    'table': '| A | B |\n| --- | --- |\n| 甲 | 乙 |',
    'aligned': '| A | B |\n| :-- | --: |\n| 甲 | 乙 |',
    'links': '[Go](https://docs.example.test/ice?q=a&b=c) ![图](https://docs.example.test/ice.png)',
    'mention': 'Hi @mapper @editor @missing19 `@mapper` [@mapper](https://example.test/)',
    'line': '甲  \n乙，comma, semicolon;\n\n**丙**',
    'strike': '**a** ~~b~~ _c_ `d`',
    'rule': '上\n\n---\n\n下',
    'path': r'路径 C:\data\file 分号; 逗号,',
}


def escape(value):
    return value.replace('\\', '\\\\').replace('\n', '\\n').replace(',', '\\,').replace(';', '\\;')


canonical = dict(cases, quote='> line\n> \n> **second**', table='| A | B |\n|---|---|\n| 甲 | 乙 |',
                 aligned='| A | B |\n|---|---|\n| 甲 | 乙 |',
                 strike='**a** ~~b~~ *c* `d`', rule='上\n\n* * *\n\n下',
                 path=r'路径 C:\\data\\file 分号; 逗号,')


class Article(HTMLParser):
    """Compare HTML elements, not the indentation or spelling of void tags."""

    def __init__(self, value):
        super().__init__()
        self.events = []
        self.pre = False
        self.feed(value)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag == 'pre':
            self.pre = True
        # The new sanitizer adds rel to anchors. Compare destinations and all
        # content-bearing attributes, including mentions and checkbox state.
        attrs = [(k, v) for k, v in attrs if (tag, k) != ('a', 'rel')]
        self.events.append(('start', tag, sorted(attrs)))

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if tag == 'pre':
            self.pre = False
        self.events.append(('end', tag))

    def handle_data(self, data):
        if self.pre or data.strip() or '\n' not in data:
            self.events.append(('text', data))


def calendar(base, who='mapper', password=None):
    return dav['access'](base, {'username': who, 'password': os.environ['LAB_LOGIN']}, password)


def description(data):
    data = data.replace('\r\n', '\n').replace('\n ', '').replace('\n\t', '')
    before_alarm = data.split('BEGIN:VALARM')[0]
    values = [line.removeprefix('DESCRIPTION:') for line in before_alarm.split('\n')
              if line.startswith('DESCRIPTION:')]
    assert len(values) <= 1
    return values[0] if values else ''


def put(client, path, text=None, *, extra='', title=None):
    uid = path.rsplit('/', 1)[1].removesuffix('.ics')
    body = '' if text is None else 'DESCRIPTION:' + escape(text) + '\r\n'
    result = client('PUT', path, dav['todo'](uid, title or uid, body+extra), code=None)
    assert result.status_code in (201, 204), (uid, result.status_code)


def articles(owner, pid, *, markdown=False):
    style = '&format=markdown' if markdown else ''
    items = owner(f'/projects/{pid}/tasks?per_page=100{style}').json()['items']
    return {row['title']: row['description'] for row in items}


def stored(pid):
    # Only the project created by this run in its private database.
    db, = restore.created
    assert type(pid) is int and pid > 0
    sql = f"SELECT json_build_array(uid,description) FROM tasks WHERE project_id={pid}"
    result = restore.out(*restore.psql, db, '-c', sql)
    return dict(json.loads(row) for row in result.splitlines())


def project(owner):
    return owner('/projects', body={'title': 'Calendar test', 'parent_project_id': 9}, code=201).json()['id']


def verify(owner, client, batch, candidate, resave):
    pid, prefix, saved = batch
    path = f'/dav/projects/{pid}/'
    assert articles(owner, pid) == saved == stored(pid), (prefix, 'persisted HTML')
    assert articles(owner, pid, markdown=True) == {prefix+k: v for k, v in canonical.items()}, (prefix, 'REST Markdown')
    if candidate:
        report = dav['items'](client('REPORT', path, dav['report'], 207, 1))
        assert len(report) == len(cases)
    for name, md in canonical.items():
        key = path + prefix + name + '.ics'
        response = client('GET', key)
        data = dav['content'](response)
        assert description(data) == escape(md), (prefix, name, 'GET')
        if candidate:
            obj = report[key].findtext('.//C:calendar-data', namespaces=dav['ns'])
            assert description(obj) == escape(md), (prefix, name, 'REPORT')
        if resave:
            # Include the original line folding and other fields. Do not
            # reconstruct DESCRIPTION or hand-normalize the client's copy.
            result = client('PUT', key, response.content.decode('utf-8'), code=None)
            assert result.status_code in (201, 204), (name, 'save', result.status_code)
    assert articles(owner, pid) == saved == stored(pid), (prefix, 'HTML after round trip')
    operations = ['GET', 'REST Markdown', 'REST HTML', 'SQL']
    if candidate:
        operations.append('REPORT')
    if resave:
        operations.append('PUT unchanged')
    print('PASS', prefix.rstrip('-'), len(cases), 'articles,', ', '.join(operations))


def editor(owner, client, prefix):
    pid = project(owner)
    path = f'/dav/projects/{pid}/{prefix}editor.ics'
    put(client, path, 'initial')
    item, = owner(f'/projects/{pid}/tasks').json()['items']
    task = '/tasks/' + str(item['id'])
    styled = '<p>精<u>雪</u> <strong>粗</strong></p>'
    owner(task, body=[dict(op='replace', path='/description', value=styled)],
          method='PATCH', **{'Content-Type': 'application/json-patch+json'})
    assert owner(task).json()['description'] == styled
    for incoming in [None, '精雪 **粗**', '精雪 __粗__\n']:
        put(client, path, incoming, title='renamed')
        saved = owner(task).json()
        assert saved['description'] == styled and saved['title'] == 'renamed', 'editor attributes'
    put(client, path, '改 **新**')
    assert owner(task).json()['description'] == '<p>改 <strong>新</strong></p>'
    put(client, path, '')
    assert owner(task).json()['description'] == ''
    assert not description(dav['content'](client('GET', path)))
    print('PASS omitted / identical / equivalent / changed / cleared DESCRIPTION')


def guards(base, owner, client):
    pid = project(owner)
    root = f'/dav/projects/{pid}/'
    path = root+'quoted.ics'
    put(client, path, extra='DESCRIPTION;ALTREP="cid:part;x=y":甲\\;乙  \\n**丙**\r\n'
                            'BEGIN:VALARM\r\nTRIGGER:-PT5M\r\nDESCRIPTION:Alarm only\r\nEND:VALARM\r\n')
    expected = escape('甲;乙  \n**丙**')
    assert description(dav['content'](client('GET', path))) == expected
    for bad in ['DESCRIPTION;ENCODING=BASE64:AA==', 'DESCRIPTION;VALUE=BINARY:AA==',
                'DESCRIPTION:<p>raw HTML</p>',
                'DESCRIPTION;CHARSET=GBK:abc', 'DESCRIPTION:' + '> ' * 80 + 'x',
                'DESCRIPTION:' + 'x' * 1_000_001]:
        client('PUT', path, dav['todo']('quoted', 'must roll back', bad+'\r\n'), 400)
    assert description(dav['content'](client('GET', path))) == expected
    assert list(articles(owner, pid)) == ['quoted']
    client('PUT', root+'empty.ics', dav['todo']('empty', 'must roll back', 'DESCRIPTION:<p>raw</p>\r\n'), 400)
    client('GET', root+'empty.ics', code=404)
    put(client, path, '   ')
    assert articles(owner, pid)['quoted'] == ''
    calendar(base, 'visitor')('GET', path, code=404)
    app = owner('/user/settings/token/caldav', method='POST', code=201).json()
    key = dav['tokens']['issue'](owner, {'caldav': ['access']})
    for name, credential in [('app', app), ('key', key)]:
        restricted = calendar(base, password=credential['token'])
        put(restricted, root+name+'.ics', 'Hi @editor')
        assert articles(owner, pid)[name] == '<p>Hi @editor</p>', name
    owner('/tokens/'+str(key['id']), method='DELETE', code=204)
    owner('/user/settings/token/caldav/'+str(app['id']), method='DELETE', code=204)
    print('PASS quoted ALTREP, VALARM, 7 atomic rejections, blank clear, foreign reader and two scoped credentials')


def exercise(base, history, write):
    owner = restore.session(base, 'mapper')
    client = calendar(base)
    candidate = bool(history) and write
    for batch in history:
        verify(owner, client, batch, candidate, resave=write)
    if not write:
        return
    prefix = 'new-' if candidate else 'old-'
    pid = project(owner)
    for name, text in cases.items():
        put(client, f'/dav/projects/{pid}/{prefix}{name}.ics', text)
    saved = articles(owner, pid)
    assert set(saved) == {prefix+n for n in cases}
    assert saved[prefix+'mention'].count('<mention-user ') == 2
    assert saved[prefix+'aligned'].count('style="text-align:') == 4
    if candidate:
        legacy = history[0][2]
        for name in cases:
            assert Article(saved[prefix+name]).events == Article(legacy['old-'+name]).events, (name, 'HTML')
    batch = (pid, prefix, saved)
    verify(owner, client, batch, candidate, resave=True)
    history.append(batch)
    editor(owner, client, prefix)
    if candidate:
        guards(base, owner, client)


if __name__ == '__main__':
    rehearse(exercise)
