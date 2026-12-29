"""Private recognition peer for the same-origin browser maintenance exercise."""

from contextlib import contextmanager
from hashlib import sha256
import json
import secrets

from browser_cutover import cycle, serve
from private_fixture import private_peer
from private_models import BASE, DOMAIN, SETTINGS
from private_realtime import CHECKSUM, PACKAGE, PEER
from roundtrip import clients
from traffic_http import candidate, sql


@contextmanager
def recorder(db, work, lab):
    wheel = (lab / PACKAGE).read_bytes()
    assert sha256(wheel).hexdigest() == CHECKSUM
    root = work / 'recognizer'
    root.mkdir()
    token = secrets.token_hex(32)
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    assert owner > 0
    with private_peer(root, DOMAIN, PEER.read_text(), {'token': token.encode(), 'library': wheel}) as (
        address, events, mode,
    ):
        connection = dict(id='cutover-voice', name='Cutover voice fixture', kind='transcription',
                          protocol='openai-realtime', model='gpt-live-transcribe', base_url=BASE)
        rule = dict(user_id=owner, connection_id=connection['id'], base_url=BASE,
                    protocol=connection['protocol'], address=address, ca_pem=(root / 'ca.crt').read_text())
        yield connection, token, rule, events, mode


def voice_switch(client, fixture, db, work, store, web, port):
    connection, token, rule, events, mode = fixture
    settings = dict(WEB_ROOT=str(web), MODEL_PRIVATE_UPSTREAMS=json.dumps([rule]))
    with candidate(db, store, **settings) as site, serve(work, site + '/api', port):
        call, _ = clients(site + '/api', ('mapper',))
        call(SETTINGS, dict(connections=[dict(connection, api_key=token)], transcription=connection['id']))
        cycle(client, 'move-3')
        assert events().count('caption openai') == 1
        mode.write_text('hold')
        cycle(client, 'voice-interim')
        assert events().count('caption openai') == 1
    cycle(client, 'maintenance-2')
    # Release the old, closed wire only after the browser has captured the queued input.
    mode.write_text('normal')
    with candidate(db, store, **settings) as site, serve(work, site + '/api', port):
        cycle(client, 'voice-resumed')
    log = events()
    assert log.count('handshake openai') == 2, log
    assert log.count('caption openai') == 2, log
    assert not any(line.startswith('unexpected') for line in log), log
