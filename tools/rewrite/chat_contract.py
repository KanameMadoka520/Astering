"""Private conversations. Auth before validators, attachment reuse and cross-version exports.

Run in tools/rewrite/lab only. No configured model, external calls or production data.
"""
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import tempfile
from uuid import uuid4
from zipfile import ZipFile

import requests

from restore import database, verify_lab, dump, restore, old, new, drive
from roundtrip import clients

CHATS = 'conversations'
IMAGE = drive['png']()
DIGEST = sha256(IMAGE).hexdigest()


class Chats:
    def __init__(self, base, legacy):
        self.legacy = legacy
        self.base = base + '/v2/ai/'
        self.anon = requests.Session()
        self.anon.trust_env = False
        _, self.owner, self.reader, self.editor, self.outsider = clients(base)
        self.others = [self.reader, self.editor, self.outsider]

    def close(self):
        for account in [self.anon, self.owner, *self.others]:
            account.close()

    def call(self, path, body=None, *, status=None, who=None, method=None, raw=False, **kwargs):
        method = method or ('POST' if body is not None or 'files' in kwargs else 'GET')
        expected = status or {'GET': 200, 'POST': 201, 'DELETE': 204}[method]
        resource = self.base + path
        with (who or self.owner).request(method, resource, json=body, timeout=10,
                                         allow_redirects=False, **kwargs) as result:
            assert result.status_code == expected, (method, path.split('?')[0], expected, result.status_code)
            if kwargs.get('stream'):
                assert 'no-store' in result.headers['Cache-Control']
                if expected == 200:
                    assert result.headers['Content-Type'].startswith('text/event-stream')
                    lines = result.iter_lines(chunk_size=1)
                    assert next(lines) == b'event: activity'
                    return json.loads(next(lines).removeprefix(b'data: '))
                return
            if expected >= 400:
                assert IMAGE not in result.content
                return
            if raw:
                return result.content, result.headers
            if result.content:
                assert 'no-store' in result.headers['Cache-Control']
                return result.json()

    def queries(self, item, title):
        for key in ('scope=test', 'scope=Active', 'scope=ALL', 'page=0', 'per_page=0',
                    'page=-1', 'per_page=-1', 'page=9223372036854775808'):
            self.call(CHATS + '?' + key, status=422)
        for key, page, per in [('page=&per_page=&scope=', 1, 50), ('page=0002', 2, 50),
                               ('page=1&page=2&per_page=1&per_page=0', 1, 1),
                               ('per_page=10000000000', 1, 50), ('page=%2B1', 1, 50)]:
            data = self.call(CHATS + '?' + key + '&q=' + title)
            assert (data['page'], data['per_page'], data['total']) == (page, per, 1), key
        assert self.call(CHATS + '?q=' + title + '&scope=archived&scope=wrong')['total'] == 0
        self.call(item + '/export?format=invalid', status=422)
        self.call(item + '/export?format=ZIP', status=422)
        self.call(CHATS + '/x', status=422)
        # A disabled module must not appear through an option repeated later.
        read = self.call('prompt?mode=read')
        assert read['system_prompt'] and isinstance(json.loads(read['tool_schema']), list)
        for query in ('mode=&project_id=&project_tasks=&compass=&notes=', 'mode=read&mode=write',
                      'mode=read&allow_delete=true'):
            assert self.call('prompt?' + query) == read, query
        for key in ('unknown=true', 'tool_modules=all', 'project_task=off'):
            result = self.call('prompt?' + key, status=200 if self.legacy else 422)
            if self.legacy:
                assert result == read
        for key in ('project_id=-1', 'mode=READ', 'mode=full', 'notes=invalid', 'allow_delete=ok'):
            self.call('prompt?' + key, status=422)
        empty = self.call('prompt?project_tasks=off&project_tasks=write&compass=off&notes=off')
        available = {row['function']['name'] for row in json.loads(empty['tool_schema'])}
        assert available == {'delegate_tasks', 'view_attachment', 'list_chat_attachments', 'read_tool_result',
                             'web_search', 'find_tools', 'ask_user', 'find_mcp_tools', 'call_mcp_tool'}
        print('PASS query defaults, limits, duplicates, prompt modes and disabled modules')

    def make(self, title):
        item = CHATS + '/' + self.call(CHATS, {'title': title})['id']
        self.queries(item, title)
        for data, code in [({'title': ' '}, 400), ({'title': 'a' * 151}, 422),
                           ({'title': 'changed', 'user_id': 1}, 422)]:
            self.call(item + '/title', data, status=code)
        self.call(item + '/organization', {'invalid': True}, status=422)
        self.call(item + '/organization', {'archived': True, 'pinned': True}, status=400)
        self.call(item + '/read', {'through_reply_id': 'stale'}, status=409)
        self.call(item + '/fork', {'turn_id': str(uuid4())}, status=404)
        for account in self.others:
            self.call(item + '/title', {'title': 'elsewhere'}, who=account, status=404)
            self.call(item + '/fork', {'turn_id': str(uuid4())}, who=account, status=404)
            self.call(item + '/events', who=account, stream=True, status=404)
        self.call(item + '/events', who=self.anon, stream=True, status=401)
        frame = self.call(item + '/events', stream=True)
        assert not frame['latest_reply_id'] and not frame['unread'] and 'contexts' not in frame
        assert self.call(CHATS + '?q=' + title)['total'] == 1
        self.call(item + '/organization', {'pinned': True})
        files = item + '/attachments'
        self.call(files + '/from-drive', {'file_id': 9999999}, status=404)
        self.call(files, files={'file': ('bad.txt', b'', 'text/plain')}, status=422)
        png = {'file': ('任务快照.png', IMAGE, 'image/png')}
        self.call(files, files=png, who=self.reader, status=404)
        attached = self.call(files, files=png)
        assert attached['id'] == DIGEST and attached['size'] == len(IMAGE)
        fid = attached['drive_file_id']
        assert fid > 0 and self.call(files, files=png)['drive_file_id'] == fid
        print('PASS private stream, stale receipt, mutation rejection and idempotent image upload')
        return item, title, fid

    def verify(self, item, title, fid):
        data = self.call(item)
        assert data['title'] == title and data['pinned'] and 'contexts' not in data
        assert [f['drive_file_id'] for f in data['draft_attachments']] == [fid]
        path = item + '/attachments/' + DIGEST
        content, headers = self.call(path, raw=True)
        assert content == IMAGE and headers['Content-Type'] == 'image/png'
        assert headers['ETag'] == '"' + DIGEST + '"'
        check = {'If-None-Match': headers['ETag']}
        body, cached = self.call(path, raw=True, status=304, headers=check)
        assert not body
        for h in (headers, cached):
            assert {'private', 'no-cache'} <= {p.strip() for p in h['Cache-Control'].split(',')}
            assert {'authorization', 'cookie'} <= {p.strip().lower() for p in h['Vary'].split(',')}
        for account in self.others:
            self.call(path, headers=check, who=account, status=404)
            self.call(item + '/export', headers=check, who=account, status=404)
        self.call(path, headers=check, who=self.anon, status=401)
        exported = self.call(item + '/export?format=json')
        assert exported['id'] == data['id'] and 'contexts' not in exported
        for fmt in ('', '?format=', '?format=zip&format=x'):
            archive, meta = self.call(item + '/export' + fmt, raw=True)
            assert 'no-store' in meta['Cache-Control'] and meta['Content-Type'] == 'application/zip'
            with ZipFile(BytesIO(archive)) as bundle:
                assert len(bundle.namelist()) == 3 and not bundle.testzip()
                assert json.loads(bundle.read('conversation.json')) == exported
                assert title.encode() in bundle.read('conversation.md')
                name, = set(bundle.namelist()) - {'conversation.json', 'conversation.md'}
                member = PurePosixPath(name)
                assert member.parts[:2] == ('attachments', DIGEST) and '..' not in member.parts
                assert not member.is_absolute() and '\\' not in name
                assert bundle.read(name) == IMAGE
        print('PASS cross-version private validators and ZIP/JSON export, original PNG intact')

    def detach(self, item, title, fid):
        path = item + '/attachments/' + DIGEST
        check = {'If-None-Match': '"' + DIGEST + '"'}
        self.call(path, method='DELETE')
        self.call(path, headers=check, status=404)
        self.call(path, method='DELETE', status=404)
        assert not self.call(item).get('draft_attachments')
        link = self.call(item + '/attachments/from-drive', {'file_id': fid})
        assert link['id'] == DIGEST and link['drive_file_id'] == fid
        self.call(item, method='DELETE')
        self.call(item, method='DELETE', status=404)
        self.call(path, headers=check, status=404)
        assert not self.call(CHATS + '?q=' + title)['total']
        another = CHATS + '/' + self.call(CHATS, {'title': '复用网盘'})['id']
        again = self.call(another + '/attachments/from-drive', {'file_id': fid})
        assert again['drive_file_id'] == fid and again['id'] == DIGEST
        self.call(another, method='DELETE')
        print('PASS detach and deletion invalidate 304, owner can still reuse drive file')


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        restore(db, root / 'dump', dump('reference', root / 'dump'))
        entries = []
        for phase, service in [('legacy', old), ('candidate', new), ('rollback', old)]:
            print(phase)
            with service(db, files) as base:
                chats = Chats(base, service is old)
                try:
                    if phase != 'rollback':
                        entries.append(chats.make('舷窗 ' + phase))
                    for entry in entries:
                        chats.verify(*entry)
                    if phase != 'legacy':
                        chats.detach(*entries.pop(0))
                finally:
                    chats.close()
        assert not entries


if __name__ == '__main__':
    main()
