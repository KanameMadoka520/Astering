"""HTTP/1: fragmented rejected bodies signal close, accepted ones keep the connection."""
from http.client import HTTPResponse
import json
import os
from pathlib import Path
import socket
import tempfile
from urllib.parse import urlparse
from restore import database, dump, new, restore, verify_lab


def request(sock, target, verb, path, headers=''):
    req = f'{verb} /api/v2/{path} HTTP/1.1\r\nHost: {target.netloc}\r\n{headers}\r\n'
    sock.sendall(req.encode('ascii'))


def response(sock, code):
    r = HTTPResponse(sock)
    r.begin()
    raw = r.read()
    assert r.status == code, r.status
    return r, raw


def verify(url):
    target = urlparse(url)
    assert target.hostname=='127.0.0.1' and target.port>=1024

    def connection():
        return socket.create_connection((target.hostname,target.port),timeout=4)

    partial = ('Content-Length: 2\r\n', 'Transfer-Encoding: chunked\r\n')
    for api, status in (('user/account-sessions/clear',403), ('user/account-sessions/remember',401),
                        ('projects/9/tasks',401), ('user/account-sessions/unknown',404)):
        for header in partial:
            with connection() as sock:
                # Deliberately withhold the remaining body until the handler responds.
                # It must not wait for, buffer, or treat those bytes as a second request.
                request(sock,target,'POST',api,'Content-Type: application/json\r\n'+header)
                result,_ = response(sock,status)
                assert result.will_close and result.getheader('Connection') == 'close', (api,status)
                assert not sock.recv(1)
    print('PASS 8 early replies, explicit close and EOF')

    with connection() as sock:
        body = json.dumps({'username':'mapper','password':os.environ['LAB_LOGIN']}).encode()
        request(sock,target,'POST','login',
                f'Content-Type: application/json\r\nContent-Length: {len(body)}\r\n')
        sock.sendall(body[:2])
        sock.sendall(body[2:])
        result,data = response(sock,200)
        assert not result.will_close
        token = json.loads(data)['token']
        request(sock,target,'GET','user','Authorization: Bearer '+token+'\r\n')
        result,data = response(sock,200)
        assert json.loads(data)['username']=='mapper' and not result.will_close
        request(sock,target,'GET','user')
        result,_ = response(sock,401)
        assert not result.will_close
        request(sock,target,'GET','info')
        response(sock,200)
    print('PASS login, authenticated read, denial without body and info on a single socket')


if __name__ == '__main__':
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        files=Path(work)/'files'
        files.mkdir()
        archive=Path(work)/'dump'
        restore(db, archive, dump('reference',archive))
        with new(db,files) as base:
            verify(base)
