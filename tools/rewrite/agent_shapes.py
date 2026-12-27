"""Private AI command shapes against isolated .81 and Rust boots. No providers."""
from contextlib import contextmanager
from hashlib import sha256
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import requests

from link_records import exchange
from restore import created, database, dump, new, old, out, psql, restore, verify_lab
from roundtrip import clients


AUTO = '/ai/automations'
CHAT = '/ai/conversations'
SETTINGS = '/ai/settings'
PREFS = '/ai/preferences'
SHARE = '/ai/connection-shares'
MCP = '/user/settings/tcy-ai/mcp'
ALIASES = '/ai/navigation/aliases'
MODULES = ['read', 'off', 'off']
POSITIONAL_POLICY = dict(mode='read', approval='smart', tool_modules=MODULES, project_id=0,
                         connection_id='', allow_delete=False, max_rounds=2, max_operations=5,
                         timeout_seconds=10, token_budget=0, mcp_server_ids=[], write_project_ids=[])
SCHEDULE = dict(kind='weekly', time='05:15', weekdays=[1, 4])
REMINDER = dict(title='本机提醒', prompt='仅限本次测试', kind='reminder', enabled=False, timezone='UTC',
                schedule=SCHEDULE, max_runtime_seconds=3600, notify_on_success=True, notify_on_failure=True)
# These are saved only after all run, discovery and diagnostic requests finish.
CHAT_URL = 'https://synthetic.example.test/v1'
MCP_URL = 'https://remote.invalid/mcp'


def sql(db, query):
    assert db in created
    return out(*psql, db, '-c', query)


def snapshot(db, folder):
    tables = ('ai_connection_shares', 'notifications', 'files', 'tasks', 'task_comments', 'projects')
    query = ''.join(f"SELECT '{table}',count(*),string_agg(xmin::text,',' ORDER BY ctid) FROM {table};"
                    for table in tables)
    # A lock can be created on first read. Never print keys, filenames or file contents.
    hashes = {}
    for path in folder.rglob('*'):
        assert not path.is_symlink()
        if path.is_file() and not path.name.endswith('.lock'):
            hashes[path] = sha256(path.read_bytes()).digest()
    return sql(db, query), hashes


class Suite:
    def __init__(self, base, db, folder, rust):
        self.base = base
        self.db = db
        self.folder = folder
        self.rust = rust
        self.marker = 'shape-'+uuid4().hex
        _, self.owner, self.reader, self.editor, _ = clients(base)
        self.rid = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
        self.eid = int(sql(db, "SELECT id FROM users WHERE username='editor'"))
        self.chat = CHAT+'/'+self.call(CHAT, dict(title='会话样本'), status=201)['id']
        self.auto = AUTO+'/'+self.call(AUTO, REMINDER, status=201)['id']
        pid = self.call('/projects', dict(title='仅用于链接权限'), status=201)['id']
        share = self.call(f'/projects/{pid}/shares', dict(name='链接', permission=1), status=201)
        self.link = exchange(base, share)
        self.count = 0

    def call(self, path, body=None, method=None, status=200, *, actor=None):
        verb = method or ('POST' if body is not None else 'GET')
        headers = {'Content-Type': 'application/json-patch+json'} if verb == 'PATCH' else {}
        res = (actor or self.owner).request(verb, self.base+'/v2'+path, json=body, headers=headers,
                                           timeout=12, allow_redirects=False)
        assert self.marker.encode() not in res.content
        assert res.status_code == status, (verb, path.split('/')[1], status, res.status_code)
        if res.content and status < 300:
            return res.json()
        return res

    @contextmanager
    def unchanged(self, name):
        before = snapshot(self.db, self.folder)
        yield
        assert before == snapshot(self.db, self.folder), name
        print('PASS', name, 'unchanged SQL and files', flush=True)

    def reject(self, cases, actor=None):
        for name, path, data, method in cases:
            try:
                self.call(path, data, method, 422, actor=actor)
            except AssertionError:
                raise AssertionError(name) from None
            self.count += 1

    def permissions(self):
        reads = [SETTINGS, CHAT, AUTO, self.auto, MCP, PREFS, ALIASES, '/ai/navigation',
                 '/ai/navigation/options', '/ai/speech/providers', '/ai/prompt', '/mcp/info',
                 SHARE+'?connection_id=chat&version='+'a'*64]
        writes = [(SETTINGS, dict(connections=[])), (CHAT, dict(title='拒绝')), (AUTO, REMINDER),
                  (MCP, dict(revision=0, connections=[]), 'PUT'), (ALIASES, dict(revision=0, aliases=[])),
                  ('/ai/navigation/intent', dict(text='打开笔记', method='assistant'))]
        with requests.Session() as anonymous, self.unchanged('human session and ownership checks'):
            anonymous.trust_env = False
            for actor, status in [(anonymous, 401), (self.link, 401 if self.rust else 403)]:
                for path in reads:
                    self.call(path, status=status, actor=actor)
                for write in writes:
                    self.call(*write, status=status, actor=actor)
            for op in [(self.chat,), (self.auto,), (self.chat+'/title', dict(title='越权')),
                       (self.auto+'/run', dict(request_id=str(uuid4()))),
                       (self.auto, dict(expected_revision=1), 'DELETE')]:
                self.call(*op, status=404, actor=self.reader)
            body = dict(connection_id='chat', version='a'*64, days=0, allow_automations=False,
                        recipients=[dict(id=self.eid, username='editor')])
            self.call(SHARE, body, status=403, actor=self.reader)

    def commands(self):
        uid = str(uuid4())
        assert not self.call(SETTINGS).get('connections')
        assert not self.call(MCP).get('connections')
        assert self.call(self.auto+'/runs')['total'] == 0
        with self.unchanged('conversation commands and run receipts'):
            self.reject([
                ('create', CHAT, ['新增'], 'POST'),
                ('title', self.chat+'/title', ['重命名'], 'POST'),
                ('organization', self.chat+'/organization', ['归档', False, True], 'POST'),
                ('fork', self.chat+'/fork', [uid], 'POST'),
                ('read', self.chat+'/read', ['stale'], 'POST'),
                ('compact', self.chat+'/compact', [], 'POST'),
                ('review', self.chat+'/review', [uid, '', 'reject'], 'POST'),
                ('steer', self.chat+'/steer', [uid, uid, '附加'], 'POST'),
                ('drive', self.chat+'/attachments/from-drive', [77777], 'POST'),
            ])
            for path in ('/ai/run', self.chat+'/messages'):
                command = dict(request_id=str(uuid4()), message='本地检查', mode='read')
                self.reject([
                    ('message', path, ['消息', uid], 'POST'),
                    ('history', path, dict(command, history=[['user', '文本']]), 'POST'),
                    ('child access', path, dict(command, subagent_access=[[], []]), 'POST'),
                    ('tool modules', path, dict(command, tool_modules=MODULES), 'POST'),
                ])
        assert self.call(self.chat)['title'] == '会话样本'
        assert self.call(CHAT)['total'] == 1
        with self.unchanged('reminder schedule, manual run and delete'):
            self.reject([
                ('create automation', AUTO, [], 'POST'),
                ('update automation', self.auto, [1], 'PUT'),
                ('schedule', AUTO, dict(REMINDER, schedule=['weekly', '', '05:15', [1, 4]]), 'POST'),
                ('options', AUTO, dict(REMINDER, options=[]), 'POST'),
                ('automation modules', AUTO, dict(REMINDER, kind='agent', options=POSITIONAL_POLICY), 'POST'),
                ('run', self.auto+'/run', [uid], 'POST'),
                ('delete', self.auto, [1], 'DELETE'),
            ])
        assert self.call(AUTO)['total'] == 1 and self.call(self.auto)['revision'] == 1
        assert self.call(self.auto+'/runs')['total'] == 0

    def diagnostics(self):
        revision = self.call(ALIASES)['revision']
        with self.unchanged('unconfigured diagnostics, speech, navigation and aliases'):
            self.reject([
                ('models', '/ai/models', [None, 'missing'], 'POST'),
                ('model test', '/ai/test', [None, 'missing'], 'POST'),
                ('draft connection', '/ai/test', dict(connection=[], web_search=True), 'POST'),
                ('cleanup', '/ai/cleanup', ['', '文字'], 'POST'),
                ('transcribe', '/ai/transcribe', ['', 'test.wav', 'YQ==', False], 'POST'),
                ('navigation audio', '/ai/navigation/transcribe', [None, 'personal', 'YQ=='], 'POST'),
                ('navigation intent', '/ai/navigation/intent', [None, 'assistant', '打开笔记'], 'POST'),
                ('recent', '/ai/navigation/intent',
                 dict(text='打开笔记', method='assistant', recent=[['notes', '本机']]), 'POST'),
                ('aliases', ALIASES, [None, revision, [dict(phrase='读书', page='notes')]], 'POST'),
                ('alias row', ALIASES, dict(revision=revision, aliases=[['读书', 'notes']]), 'POST'),
                ('MCP test', MCP+'/test', [], 'POST'),
            ])
        assert self.call(ALIASES)['revision'] == revision

    def preferences(self):
        rev = self.call(PREFS)['revision']
        with self.unchanged('preferences and nested options'):
            self.reject([
                ('preferences', PREFS, [None, rev, '', []], 'POST'),
                ('profile', PREFS, dict(revision=rev, profiles=[
                    ['custom-1', '阅读', dict(mode='read', approval='smart')]]), 'POST'),
                ('profile options', PREFS, dict(revision=rev, profiles=[
                    dict(id='custom-1', name='阅读', options=[])]), 'POST'),
                ('profile modules', PREFS, dict(revision=rev, default_profile='custom-1', profiles=[
                    dict(id='custom-1', name='阅读', options=POSITIONAL_POLICY)]), 'POST'),
            ])
        assert self.call(PREFS)['revision'] == rev

    def mcp(self):
        rev = self.call(MCP)['revision']
        positional = [None, 'remote', '测试', MCP_URL, 'custom', 'streamable_http', False]
        with self.unchanged('MCP replacement and patch projection'):
            self.reject([
                ('MCP replacement', MCP, [None, rev, []], 'PUT'),
                ('MCP connection', MCP, dict(revision=rev, connections=[positional]), 'PUT'),
                ('MCP patch', MCP, [dict(op='replace', path='/connections', value=[positional])], 'PATCH'),
            ])
        assert self.call(MCP)['revision'] == rev
        connection = dict(id='remote', name='测试', url=MCP_URL, preset='custom',
                          transport='streamable_http', enabled=False)
        self.call(MCP, dict(revision=rev, connections=[connection]), 'PUT')
        self.call(MCP, [dict(op='replace', path='/connections/0/name', value='修改')], 'PATCH')
        assert self.call(MCP)['connections'][0]['name'] == '修改'
        print('PASS valid MCP JSON Patch on a disabled, unconnected fixture', flush=True)

    def grants(self):
        connection = dict(id='chat', name='测试', kind='chat', model='sample',
                          base_url=CHAT_URL, api_key=self.marker)
        voice = dict(connection, id='voice', kind='transcription', speech=[])
        submitted = 'invalid-'+uuid4().hex
        positional = ['', None, 0, False, '', '', '', 0, 0, [], '', False,
                      'openai-chat', 'chat', '测试', CHAT_URL, 'sample', 'chat', submitted, False]
        self.call(SETTINGS, dict(connections=[connection], persona='none', assistant='chat'))
        version = self.call(SETTINGS)['share_controls'][0]['version']
        with self.unchanged('model settings and speech options'):
            self.reject([
                ('empty settings', SETTINGS, [], 'POST'),
                ('speech', SETTINGS, dict(connections=[connection, voice], assistant='chat',
                                           transcription='voice'), 'POST'),
            ])
            # .81 includes the offending array in the validation error. Use a
            # second marker to distinguish it from the stored secret.
            error = self.call(SETTINGS, dict(connections=[positional], assistant='chat'), status=422)
            assert (submitted.encode() in error.content) == (not self.rust)
            self.count += 1
        assert self.call(SETTINGS)['share_controls'][0]['version'] == version
        recipient = dict(id=self.rid, username='reader')
        grant = dict(connection_id='chat', version=version, recipients=[recipient],
                     days=1, allow_automations=False)
        count = 'SELECT count(*) FROM ai_connection_shares'
        initial = int(sql(self.db, count))
        with self.unchanged('grant command and individual recipients'):
            self.reject([
                ('grant', SHARE, [None, 'chat', version, [recipient], 1, False], 'POST'),
                ('recipient', SHARE, dict(grant, recipients=[[self.eid, 'editor']]), 'POST'),
            ])
        assert int(sql(self.db, count)) == initial
        assert self.call(SHARE, grant, status=201)['added'] == 1
        assert int(sql(self.db, count)) == initial+1
        shared = self.call(SETTINGS, actor=self.reader)['shared_connections'][0]
        assert not {'base_url', 'api_key', 'workspace_id', 'speech', 'user_id'} & shared.keys()
        assert not self.call(SETTINGS, actor=self.editor).get('shared_connections')
        with self.unchanged('recipient shared choice'):
            self.reject([
                ('shared choice', SETTINGS+'/shared-choice', ['assistant', '', shared['id']], 'POST')
            ], actor=self.reader)
        assert not self.call(SETTINGS, actor=self.reader).get('assistant')
        path = SHARE+'/'+shared['id'].removeprefix('shared-')
        self.call(path, method='DELETE', status=403, actor=self.editor)
        self.call(path, method='DELETE', status=204)
        assert int(sql(self.db, count)) == initial
        print('PASS valid named grant, redacted projection, owner-only revocation', flush=True)

    def attachment(self):
        res = self.owner.post(self.base+'/v2'+self.chat+'/attachments',
                              files={'file': ('shape.txt', b'local attachment', 'text/plain')},
                              allow_redirects=False, timeout=12)
        assert res.status_code == 201 and self.marker.encode() not in res.content
        assert len(self.call(self.chat)['draft_attachments']) == 1
        print('PASS multipart upload remains available', flush=True)

    def run(self):
        self.permissions()
        self.commands()
        self.diagnostics()
        self.preferences()
        self.mcp()
        self.grants()
        self.attachment()
        self.link.close()
        assert self.count == 48
        print('PASS', self.count, 'invalid shapes returned 422', flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work:
        root = Path(work)
        archive = root/'reference.dump'
        digest = dump('reference', archive)
        for app, stage in [(old, 'a'), (new, 'b')]:
            files = root/stage
            files.mkdir()
            with database(stage) as db:
                restore(db, archive, digest)
                account = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
                with app(db, files, operator=account) as base:
                    Suite(base, db, files, app is new).run()
            print('PASS', app.__name__, 'independent temporary database', flush=True)


if __name__ == '__main__':
    main()
