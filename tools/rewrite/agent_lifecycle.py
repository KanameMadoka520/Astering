"""Normal HTTP builds only. Run tools/rewrite/lab run python3 -Bu tools/rewrite/agent_lifecycle.py.

Every user, secret and file belongs to a disposable rehearsal. No live model,
outbound network, test provider, HTTP stubs, signature overrides or edited
conversation data. Use a reserved but non-listening loopback port to exercise
local provider refusal. Both applications keep their ordinary egress rules.
"""
import hashlib
import os
from pathlib import Path
import secrets
import socket
import tempfile
import time
from uuid import uuid4

from restore import ROOT, database, dump, new, old, out, psql, restore, verify_lab
from roundtrip import clients

CHATS = '/ai/conversations'
KEY = 'synthetic-only-' + secrets.token_hex(16)


def uid():
    return str(uuid4())


def command(approval='smart', mode='read'):
    return {'request_id': uid(), 'message': '检查会话中断后的操作记录',
            'history': [], 'mode': mode, 'approval': approval, 'project_id': 0,
            'allow_delete': False, 'search_mode': 'off', 'timeout_seconds': 15}


class API:
    def __init__(self, base, user, peer):
        _, self.owner, self.other = clients(base, (user, peer))
        self.base = base
        self.candidate = base.startswith('http://127.0.0.1:')

    def request(self, path, body=None, *, status=200, peer=False):
        actual, result = self.reply(path, body, peer=peer)
        label = 'conversation' if path.count('/') == 3 else path.rsplit('/', 1)[-1]
        assert actual == status, (label, status, actual)
        return result

    def reply(self, path, body=None, *, peer=False):
        client = self.other if peer else self.owner
        method = 'POST' if body is not None else 'GET'
        response = client.request(method, self.base + '/v2' + path, json=body,
                                  allow_redirects=False, timeout=25)
        # Keep payloads, endpoints, credentials and conversation IDs out of logs.
        assert KEY.encode() not in response.content
        result = response.json() if response.content else {}
        assert isinstance(result, dict)
        return response.status_code, result

    def idle(self, chat):
        deadline = time.monotonic() + 25
        wait = .08
        while time.monotonic() < deadline:
            item = self.request(chat)
            if not item.get('compacting') and all(t['status'] != 'running' for t in item.get('turns') or []):
                return item
            time.sleep(wait)
            wait = min(1., wait * 2)
        raise AssertionError('A blocked provider did not settle')

    def check_peer(self, chat, turn):
        self.request(chat, peer=True, status=404)
        for endpoint, body in [
            ('messages', command('unattended', 'write')),
            ('review', {'decision': 'approve', 'turn_id': turn, 'operation_id': uid()}),
            ('steer', {'turn_id': turn, 'message': '越权补充', 'request_id': uid()}),
            ('compact', {}), ('stop', {}),
        ]:
            self.request(chat + '/' + endpoint, body, status=404, peer=True)

    def verify_no_model(self, chat):
        self.request(chat + '/messages', command(), status=400)
        self.request(chat + '/compact', {}, status=400)
        self.request(chat + '/review', {'turn_id': uid(), 'decision': 'reject'}, status=409)
        self.request(chat + '/steer', {'turn_id': uid(), 'message': '补充', 'request_id': uid()}, status=409)
        self.request(chat + '/stop', {}, status=201)
        assert not self.idle(chat)['turns']
        no_model = command('unattended', 'write')
        reply = self.request('/ai/run', no_model)
        assert reply.get('reply') and not reply.get('actions') and not reply.get('model')
        assert self.request('/ai/run', no_model) == reply
        changed = {**no_model, 'message': '变更请求'}
        self.request('/ai/run', changed, status=409)
        # Another owner's same request key is a distinct command.
        peer_setup = self.request('/ai/run', changed, peer=True)
        assert not peer_setup.get('model') and not peer_setup.get('actions')
        if self.candidate:
            assert reply['error_code'] == 'CONNECTION_UNAVAILABLE' and reply['stage'] == 'configuration'
        return no_model

    def setup(self, port):
        model = {'id': 'local', 'kind': 'chat', 'name': '本地拒绝测试', 'model': 'synthetic',
                 'input_types': ['text', 'image'],
                 'base_url': f'https://127.0.0.1:{port}/v1', 'api_key': KEY}
        self.request('/ai/settings', {'connections': [model], 'assistant': 'local'})

    def standalone(self, unset):
        # A stale no-model request must never start working after an account
        # adds a connection. .81 returns its cached notice. Rust binds the
        # model choice to the ticket and reports a stale request instead.
        if self.candidate:
            self.request('/ai/run', unset, status=409)
            # The legacy one-shot handler disregards explicit selections.
            # The candidate must never route a missing connection to a default.
            self.request('/ai/run', {**command(), 'connection_id': 'not-configured'}, status=400)
        else:
            assert not self.request('/ai/run', unset).get('actions')
        for approval in ('smart', 'review', 'auto', 'unattended'):
            body = command(approval, 'write')
            reply = self.request('/ai/run', body)
            assert not reply.get('actions') and not reply.get('operations') and not reply.get('pending')
            assert reply.get('error') or reply.get('error_code')
            assert self.request('/ai/run', body) == reply
            self.request('/ai/run', {**body, 'message': '不要重放'}, status=409)
        self.request('/ai/run', command('unsupported'), status=422)

    def verify_failed(self, chat, reference):
        item = self.idle(chat)
        assert len(item['turns']) == 1
        turn = item['turns'][0]
        assert turn['id'] == reference['id'] and turn['status'] == 'failed'
        assert turn['request_id'] == reference['request_id'] and turn['prompt'] == reference['prompt']
        assert not turn['result'].get('actions') and not turn['result'].get('operations')
        assert not turn['result'].get('pending')
        assert turn['result'].get('error') or turn['result'].get('error_code')
        assert 'contexts' not in item and 'state' not in turn
        return turn

    def image(self, chat, source, media):
        # Exercise real image preparation before the refused inference call.
        # The credited scene, image fixture and public logo contain no account data.
        data = (ROOT / source).read_bytes()
        reply = self.owner.post(self.base + '/v2' + chat + '/attachments',
                                files={'file': (Path(source).name, data, media)},
                                timeout=12, allow_redirects=False)
        assert reply.status_code == 201, reply.status_code
        item = reply.json()
        assert item['size'] == len(data) and item['id'] == hashlib.sha256(data).hexdigest()
        return item['id']

    def lifecycle(self, port):
        chat = CHATS + '/' + self.request(CHATS, {'title': '离线调用'}, status=201)['id']
        self.check_peer(chat, uid())
        unset = self.verify_no_model(chat)
        self.setup(port)
        self.standalone(unset)
        self.request(chat + '/compact', {}, status=400)
        self.request(chat + '/messages', {**command(), 'connection_id': 'not-configured'}, status=400)
        request = command('review', 'write')
        text = self.turn(chat, request)
        self.cancel()
        chat = CHATS + '/' + self.request(CHATS, {'title': '离线图文'}, status=201)['id']
        request = command('review', 'write')
        request['attachment_ids'] = [
            self.image(chat, 'web/src/art/scene-01.webp', 'image/webp'),
            self.image(chat, 'frontend/tests/fixtures/image.jpg', 'image/jpeg'),
            self.image(chat, 'frontend/originalMedia/brand/astering-rift-generated.png', 'image/png'),
        ]
        media = self.turn(chat, request)
        return text, media

    def turn(self, chat, request):
        self.request(chat + '/messages', command('unsupported'), status=422)
        receipt = self.request(chat + '/messages', request, status=201)['turns'][-1]
        assert receipt['request_id'] == request['request_id']
        tid = receipt['id']
        message = {'turn_id': tid, 'message': '请保留原指令', 'request_id': uid()}
        # An outbound block can beat the next HTTP request. Either we receive
        # a durable steering receipt or the terminal turn refuses it. Never
        # relax provider checks to force a particular scheduling outcome.
        step = chat + '/steer'
        code, _ = self.reply(step, message)
        assert code in (201, 409)
        finished = self.verify_failed(chat, receipt)
        rows = finished.get('steering') or []
        assert len(rows) == int(code == 201)
        if rows:
            assert rows[0]['request_id'] == message['request_id'] and rows[0]['message'] == message['message']
            self.request(step, message, status=201)
            self.request(step, {**message, 'message': '不要重放'}, status=409)
        self.request(step, {**message, 'request_id': uid()}, status=409)
        self.request(chat + '/messages', request, status=201)
        self.request(chat + '/messages', {**request, 'message': '不要重放'}, status=409)
        self.check_peer(chat, tid)
        self.review(chat, receipt)
        self.request(chat + '/compact', {}, status=201)
        compact = self.idle(chat)
        assert compact.get('compact_error') and not compact.get('compactions')
        self.verify_failed(chat, receipt)
        self.request(chat + '/stop', {}, status=201)
        print('Local failure, stale previews, replay, stop and policies verified. Steering HTTP', code, flush=True)
        return chat, receipt, message if rows else None

    def review(self, chat, receipt):
        path = chat + '/review'
        for decision in ('approve', 'reject', 'continue'):
            self.request(path, {'turn_id': receipt['id'], 'operation_id': uid(), 'decision': decision}, status=409)
        self.request(path, {'turn_id': receipt['id'], 'decision': 'unsupported'}, status=422)
        self.request(path, {'turn_id': receipt['id'], 'decision': 'edit', 'arguments': 'a' * 64001}, status=422)
        self.request(path, {'turn_id': receipt['id'], 'decision': 'answer', 'answer': 'a' * 12001}, status=422)
        self.request(path, {'turn_id': uid(), 'decision': 'retry'}, status=409)
        self.request(path, {'turn_id': receipt['id'], 'decision': 'retry'}, status=201)
        self.verify_failed(chat, receipt)

    def cancel(self):
        chat = CHATS + '/' + self.request(CHATS, {'title': '取消'}, status=201)['id']
        self.request(chat + '/messages', command(), status=201)
        self.request(chat + '/stop', {}, status=201)
        item = self.idle(chat)
        assert len(item['turns']) == 1
        turn = item['turns'][0]
        assert turn['status'] in ('stopped', 'failed')
        assert not turn['result'].get('actions') and not turn['result'].get('operations')
        print('Cancel outcome', turn['status'], flush=True)

    def resume(self, items, retry):
        for saved in items:
            self.resume_item(saved, retry)

    def resume_item(self, saved, retry):
        chat, receipt, steering = saved
        self.check_peer(chat, receipt['id'])
        state = self.verify_failed(chat, receipt)
        if steering:
            path = chat + '/steer'
            self.request(path, steering, status=201)
            self.request(path, {**steering, 'message': '禁止重复'}, status=409)
            assert len(state['steering']) == 1
            assert len(self.verify_failed(chat, receipt)['steering']) == 1
            assert state['steering'][0]['request_id'] == steering['request_id']
        if retry:
            self.review(chat, receipt)


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db, socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        archive = root / 'dump'
        restore(db, archive, dump('reference', archive))
        counts = "SELECT (SELECT count(*) FROM tasks),(SELECT count(*) FROM task_comments),(SELECT count(*) FROM projects)"
        initial = out(*psql, db, '-c', counts)
        with old(db, files) as base:
            legacy = API(base, 'mapper', 'visitor').lifecycle(port)
        with new(db, files) as base:
            API(base, 'mapper', 'visitor').resume(legacy, True)
            candidate = API(base, 'reader', 'editor').lifecycle(port)
        with new(db, files) as base:
            API(base, 'mapper', 'visitor').resume(legacy, False)
            API(base, 'reader', 'editor').resume(candidate, True)
        with old(db, files) as base:
            API(base, 'mapper', 'visitor').resume(legacy, False)
            API(base, 'reader', 'editor').resume(candidate, False)
        # A refusal can legitimately finish a turn before a second HTTP call.
        # Require a positive receipt and its cross-version replay in this run.
        assert any(saved[-1] for saved in (*legacy, *candidate)), 'no in-flight steering receipt'
        assert initial == out(*psql, db, '-c', counts)
        private = files / '.tcymc-ai'
        assert private.is_dir()
        for f in private.rglob('*'):
            if f.is_file():
                assert KEY.encode() not in f.read_bytes()
        print('Ordinary .81 → Rust → Rust restart → .81 passed without model access.')


if __name__ == '__main__':
    main()
