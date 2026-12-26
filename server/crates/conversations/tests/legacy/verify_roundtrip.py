"""Private AI data compatibility across live .81 -> Rust -> .81 switches.

Only synthetic accounts in a fresh copy of the isolated lab reference are used.
The Go fixture seeds one completed turn so no model or external endpoint is
needed. Everything else is produced through the servers' HTTP interfaces.
"""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
from uuid import uuid4
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[5]
sys.path.insert(0, str(ROOT / 'tools/rewrite'))
from restore import database, dump, new, old, out, psql, restore, verify_lab
from roundtrip import clients

CHATS = '/ai/conversations'
SEED = CHATS + '/018cf7ac-cee6-798d-9888-000000000000'
SETTINGS = '/ai/settings'
PREFS = '/ai/preferences'
MCP = '/user/settings/tcy-ai/mcp'
VOICE = '/ai/navigation'
ALIASES = VOICE + '/aliases'
SHARES = '/ai/connection-shares'
MARKER = 'synthetic-only-' + uuid4().hex


def api(base):
    _, owner, reader, editor, stranger = clients(base)

    def call(path, data=None, *, status=200, method=None, who=owner, raw=False, **kwargs):
        method = method or ('GET' if data is None else 'POST')
        if method == 'PATCH':
            kwargs['headers'] = {'Content-Type': 'application/json-patch+json'}
        response = who.request(method, base + '/v2' + path, json=data, timeout=10,
                               allow_redirects=False, **kwargs)
        assert response.status_code == status, (method, path.split('?')[0], status, response.status_code)
        if kwargs.get('stream'):
            return response
        # No response body (including errors, attachments and exports) may echo keys.
        assert MARKER.encode() not in response.content
        if raw:
            return response.content
        return response.json() if response.content else None

    return call, (reader, editor, stranger)


def export_and_read(call, others, history):
    item = call(SEED)
    assert 'contexts' not in item and len(item['turns']) == 1
    receipt = item['latest_reply_id']
    assert history.setdefault('receipt', receipt) == receipt and receipt
    assert call(SEED + '/read', {'through_reply_id': receipt})['unread'] is False
    call(SEED + '/read', {'through_reply_id': 'stale'}, status=409)
    assert call(CHATS + '?q=双语&scope=archived')['total'] == 1
    for kind in ('activity', 'snapshot'):
        media = 'text/event-stream' + (';vikunja-events=delta-v1' if kind == 'snapshot' else '')
        with call(SEED + '/events', stream=True, headers={'Accept': media}) as response:
            assert 'text/event-stream' in response.headers['Content-Type']
            assert 'no-store' in response.headers['Cache-Control']
            lines = response.iter_lines(chunk_size=1)
            assert next(lines) == f'event: {kind}'.encode()
            body = next(lines)
            assert body.startswith(b'data: ') and MARKER.encode() not in body
            frame = json.loads(body[6:])
            if kind == 'snapshot':
                assert frame['revision'] == 1
                frame = frame['snapshot']
            assert frame['latest_reply_id'] == receipt and frame['unread'] is False
    exported = call(SEED + '/export?format=json')
    assert 'contexts' not in exported
    plain = call(SEED + '/export?format=md', raw=True)
    assert '关于双语计划'.encode() in plain
    with ZipFile(BytesIO(call(SEED + '/export', raw=True))) as archive:
        assert json.loads(archive.read('conversation.json')) == exported
        assert '关于双语计划'.encode() in archive.read('conversation.md')
    for who in others:
        for path in (SEED, SEED + '/events', SEED + '/export'):
            call(path, who=who, status=404)
        call(SEED + '/read', {'through_reply_id': receipt}, who=who, status=404)
        call(SEED, method='DELETE', who=who, status=404)
    # These probes are by the reader, without any assigned model, against
    # someone else's chat. Policy must reject them before resolving a provider.
    reader = others[0]
    turn_id = item['turns'][0]['id']
    run = {'request_id': str(uuid4()), 'mode': 'read', 'message': '只读检查'}
    review = {'turn_id': turn_id, 'decision': 'reject'}
    steer = {'turn_id': turn_id, 'request_id': str(uuid4()), 'message': '附加要求'}
    for method, data in [('review', review), ('steer', steer), ('stop', None),
                         ('messages', run), ('compact', {})]:
        call(SEED + '/' + method, data, method='POST', who=reader, status=404)
    return turn_id


def verify_chat(call, others, row):
    resource, fid, content, title = row
    item = call(resource)
    assert item['title'] == title and item['pinned']
    assert len(item['draft_attachments']) == 1
    draft = item['draft_attachments'][0]
    assert draft['drive_file_id'] == fid and draft['size'] == len(content)
    assert draft['id'] == sha256(content).hexdigest()
    url = resource + '/attachments/' + draft['id']
    assert call(url, raw=True) == content
    result = call(CHATS + '?q=' + title + '&scope=active&per_page=1')
    assert result['total'] == 1 and result['items'][0]['id'] == item['id']
    for who in others:
        assert call(CHATS + '?q=' + title, who=who)['total'] == 0
        call(resource, who=who, status=404)
        call(url, who=who, status=404)
        call(url, method='DELETE', who=who, status=404)
        call(resource + '/organization', {'archived': True}, who=who, status=404)


def write_chat(call, others, history, turn_id, phase):
    title = '观测站-' + phase
    link = CHATS + '/' + call(SEED + '/fork', {'turn_id': turn_id}, status=201)['id']
    assert call(link)['turns'][0]['prompt'] == '关于双语计划'
    call(link, method='DELETE', status=204)
    call(link, status=404)
    resource = CHATS + '/' + call(CHATS, {'title': '暂存-' + phase}, status=201)['id']
    call(resource + '/stop', method='POST', status=201)
    call(resource + '/title', {'title': title}, status=201)
    call(resource + '/organization', {'archived': True}, status=201)
    assert call(CHATS + '?q=' + title + '&scope=archived')['total'] == 1
    call(resource + '/organization', {'archived': False}, status=201)
    call(resource + '/organization', {'pinned': True}, status=201)
    content = ('照片手记 / ' + phase).encode()
    file = {'file': ('档案.txt', content, 'text/plain')}
    files = resource + '/attachments'
    item = call(files, method='POST', files=file, status=201)
    fid = item['drive_file_id']
    assert call(files, method='POST', files=file, status=201)['drive_file_id'] == fid
    remove = files + '/' + item['id']
    call(remove, method='DELETE', status=204)
    call(remove, status=404)
    assert call(files + '/from-drive', {'file_id': fid}, status=201)['id'] == item['id']
    for who in others:
        home = CHATS + '/' + call(CHATS, {'title': '个人测试'}, who=who, status=201)['id']
        call(home + '/attachments/from-drive', {'file_id': fid}, status=404, who=who)
        call(home, method='DELETE', status=204, who=who)
    row = resource, fid, content, title
    history['chats'].append(row)
    verify_chat(call, others, row)


def verify_settings(call, others, phase):
    assert len(call('/ai/speech/providers')) == 7
    value = call(SETTINGS)
    connections = value['connections']
    assert len(connections) == 2 and all(c['has_key'] for c in connections)
    assert value['persona'] == 'none' and value['assistant'] == 'chat'
    assert connections[0]['name'] == '对话-' + phase and connections[1]['kind'] == 'transcription'
    prefs = call(PREFS)
    assert prefs['default_profile'] == 'custom-1' and prefs['profiles'][0]['name'] == '阅读-' + phase
    assert call(MCP)['connections'][0]['name'] == '工具-' + phase
    assert call(MCP)['connections'][0]['has_key']
    assert call(ALIASES)['aliases'][0]['phrase'] == 'Aster ' + phase
    caps = call(VOICE)
    assert caps['assistant'] and caps['personal'] and caps['has_aliases']
    options = call(VOICE + '/options')
    assert len(options['speech']) == 1 and options['profiles'][0]['connection_id'] == 'chat'
    assert 'example.test' not in json.dumps(options)
    for who in others:
        assert not call(MCP, who=who).get('connections')
        assert not call(SETTINGS, who=who).get('connections')
        assert not call(ALIASES, who=who).get('aliases')
        assert not call(PREFS, who=who).get('profiles')


def write_settings(call, phase):
    connections = [
        {'id': 'chat', 'name': '对话-' + phase, 'model': 'sample', 'kind': 'chat',
         'input_types': ['text', 'image'], 'base_url': 'https://synthetic.example.test/v1'},
        {'id': 'asr', 'name': '语音', 'kind': 'transcription', 'protocol': 'qwen-asr-realtime',
         'base_url': 'wss://synthetic.example.test/v1', 'model': 'realtime'},
    ]
    if phase == 'Go':
        for item in connections:
            item['api_key'] = MARKER
    body = {'assistant': 'chat', 'transcription': 'asr', 'persona': 'none', 'connections': connections}
    call(SETTINGS, body)
    prefs = {'revision': call(PREFS)['revision'], 'default_profile': 'custom-1',
             'profiles': [{'id': 'custom-1', 'name': '阅读-' + phase,
                           'options': {'mode': 'read', 'approval': 'smart', 'max_rounds': 2, 'max_operations': 5, 'timeout_seconds': 10,
                                       'connection_id': 'chat'}}]}
    for field in ('mode', 'approval'):
        missing = deepcopy(prefs)
        del missing['profiles'][0]['options'][field]
        call(PREFS, missing, status=400)
    call(PREFS, prefs)
    call(PREFS, prefs, status=409)
    aliases = {'revision': call(ALIASES)['revision'],
               'aliases': [{'phrase': 'Ａｓｔｅｒ ' + phase, 'page': 'notes'}]}
    call(ALIASES, aliases)
    call(ALIASES, aliases, status=409)
    connection = {'name': '临时', 'id': 'remote', 'url': 'https://remote.invalid/mcp',
                  'transport': 'streamable_http', 'preset': 'custom', 'enabled': False}
    prior = call(MCP)
    if phase == 'Go':
        connection['api_key'] = MARKER
    else:
        connection['revision'] = prior['connections'][0]['revision']
    mcp = {'revision': prior['revision'], 'connections': [connection]}
    call(MCP, mcp, method='PUT')
    call(MCP, mcp, method='PUT', status=409)
    patch = [{'op': 'replace', 'path': '/connections/0/name', 'value': '工具-' + phase}]
    call(MCP, patch, method='PATCH')


def reject_grants(call, reader, account):
    # Only mapper is an operator. Existing permissions
    # inside a project never authorize sharing another account's credentials.
    version = 'a' * 64
    key = str(uuid4())
    grant = {'connection_id': 'chat', 'version': version, 'days': 0,
             'recipients': [{'id': account, 'username': 'mapper'}], 'allow_automations': False}
    call(SHARES + '?connection_id=chat&version=1', who=reader, status=422)
    call(SHARES + '?connection_id=chat&version=' + version, who=reader, status=403)
    call(SHARES, grant, who=reader, status=403)
    call(SHARES + '/' + key, method='DELETE', who=reader, status=403)
    choose = {'role': 'assistant', 'expected_id': '', 'connection_id': 'shared-' + key}
    call(SETTINGS + '/shared-choice', choose, who=reader, status=400)
    assert not call(SETTINGS, who=reader).get('assistant')


def controls(call):
    rows = call(SETTINGS)['share_controls']
    return {row['connection_id']: row for row in rows}


def verify_grants(call, others, grants, phase):
    reader, editor, stranger = others
    for person in (editor, stranger):
        assert not call(SETTINGS, who=person).get('shared_connections')
    view = call(SETTINGS, who=reader)
    assert 'share_controls' not in view
    ids = {row['id']: row for row in view.get('shared_connections', [])}
    assert ids.keys() == set(grants.values())
    if not grants:
        return
    assert view['assistant'] == grants['chat'] and view['transcription'] == grants['asr']
    assert ids[grants['chat']]['name'] == '对话-' + phase
    assert ids[grants['chat']]['allow_automations']
    assert not ids[grants['asr']]['allow_automations']
    assert ids[grants['asr']]['expires_at'] and 'expires_at' not in ids[grants['chat']]
    for row in ids.values():
        assert not {'base_url', 'api_key', 'speech', 'workspace_id', 'user_id'} & row.keys()
        assert row['shared_by'] == 'mapper'
    options = call(VOICE + '/options', who=reader)
    assert options['speech'][0]['connection_id'] == grants['asr']
    assert options['profiles'][0]['connection_id'] == grants['chat']
    assert 'example.test' not in json.dumps(options)
    assert all(row['count'] == 1 for row in controls(call).values())


def share(base, history, phase):
    call, others = api(base)
    reader, editor, _ = others
    prior = history.pop('grants', {})
    verify_grants(call, others, prior, history['phase'])
    for key in prior.values():
        url = SHARES + '/' + key.removeprefix('shared-')
        call(url, method='DELETE', who=editor, status=403)
        call(url, method='DELETE', status=204)
        call(url, method='DELETE', status=404)
    verify_grants(call, others, {}, history['phase'])
    if not phase:
        print('Rollback passed revocation of Rust grants', flush=True)
        return
    grants = {}
    for kind, role in [('chat', 'assistant'), ('asr', 'transcription')]:
        version = controls(call)[kind]['version']
        url = f'{SHARES}?connection_id={kind}&version={version}'
        available = call(url + '&q=reader')['items']
        target = next(row for row in available if row['username'] == 'reader')
        assert 'email' not in target
        payload = {'connection_id': kind, 'version': version, 'allow_automations': kind == 'chat',
                   'days': 0 if kind == 'chat' else 1,
                   'recipients': [{'id': target['id'], 'username': 'reader'}]}
        bad = deepcopy(payload)
        bad['recipients'][0]['username'] = 'mismatch'
        call(SHARES, bad, status=409)
        assert call(SHARES, payload, status=201)['added'] == 1
        call(SHARES, payload, status=409)
        choices = call(url + '&shared_only=true')['items']
        assert len(choices) == 1 and choices[0]['username'] == 'reader'
        gid = 'shared-' + choices[0]['grant_id']
        assert gid not in prior.values()
        current = call(SETTINGS, who=reader).get(role, '')
        choice = {'role': role, 'connection_id': gid, 'expected_id': current}
        assert call(SETTINGS + '/shared-choice', choice, who=reader)[role] == gid
        call(SETTINGS + '/shared-choice', choice, who=reader, status=409)
        grants[kind] = gid
    verify_grants(call, others, grants, phase)
    history['grants'] = grants
    history['versions'] = {k: v['version'] for k, v in controls(call).items()}
    print(phase, 'passed model and speech sharing, privacy and defaults', flush=True)


def exercise(base, history, phase):
    call, others = api(base)
    turn = export_and_read(call, others, history)
    for row in history['chats']:
        verify_chat(call, others, row)
    if history['phase']:
        verify_settings(call, others, history['phase'])
        assert {k: v['version'] for k, v in controls(call).items()} == history['versions']
        verify_grants(call, others, history['grants'], history['phase'])
    for query in ('?mode=read&project_tasks=read', '?mode=write&notes=write'):
        prompt = call('/ai/prompt' + query)
        assert prompt['system_prompt'] and json.loads(prompt['tool_schema'])
    reject_grants(call, others[2], history['owner'])
    if phase:
        write_chat(call, others, history, turn, phase)
        write_settings(call, phase)
        verify_settings(call, others, phase)
        history['phase'] = phase
    print(phase or 'Rollback', 'passed private conversations, files, aliases, settings and MCP', flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory(prefix='astering-test-') as work, database('a') as db:
        root = Path(work)
        archive, files = root/'dump', root/'files'
        restore(db, archive, dump('reference', archive))
        owner = int(out(*psql, db, '-c', "SELECT id FROM users WHERE username='mapper'"))
        assert owner > 0
        sp.run([ROOT/'server/target/conversations-oracle', files, 'rehearsal', str(owner)],
               check=True, env={'LAB_SECRET': os.environ['LAB_SECRET']})
        history = {'chats': [], 'phase': None, 'owner': owner}
        for app, phase in [(old, 'Go'), (new, 'Rust'), (old, None)]:
            with app(db, files, operator=owner) as base:
                exercise(base, history, phase)
            # A fresh service keeps each stage within .81's default request limit.
            with app(db, files, operator=owner) as base:
                share(base, history, phase)
            private = files / '.tcymc-ai'
            assert private.is_dir()
            for item in private.rglob('*'):
                if item.is_file():
                    raw = item.read_bytes()
                    assert MARKER.encode() not in raw and '关于双语计划'.encode() not in raw
        print('Completed offline round-trip with one seeded completed conversation.')


if __name__ == '__main__':
    main()
