"""Exercise the maintenance receipt guard through Nginx and private Unix HTTP sockets."""

from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import select
import shutil
import signal
import socket
from socketserver import UnixStreamServer
import subprocess as sp
from tempfile import TemporaryDirectory
from threading import Thread
import time
from unittest import TestCase, main


HERE = Path(__file__).resolve().parent
KEY = 'b22a6694-8eaa-4ba7-8445-729f1e83312a'
BODY = b'{"title":"Synthetic creation witness"}'
CREATIONS = (
    '/api/v2/projects/42/tasks',
    '/api/v2/projects/42/tasks/bulk',
    '/api/v2/notes',
    '/api/v2/compass/spaces/31/entries',
    '/api/v2/ai/automations',
)


class UnixConnection(HTTPConnection):
    def __init__(self, path):
        super().__init__('astering.test', timeout=2)
        self.path = str(path)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class Recorder(BaseHTTPRequestHandler):
    def reply(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        received = (self.command, self.path, self.headers.get('Idempotency-Key'), body)
        self.server.received.append(received)
        response = json.dumps({'upstream': self.server.release}).encode()
        self.send_response(201 if self.command == 'POST' else 200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'private, no-cache')
        self.send_header('Content-Length', str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    do_GET = do_POST = do_PATCH = do_OPTIONS = reply

    def log_message(self, _format, *_args):
        pass


@contextmanager
def upstream(path, release):
    with UnixStreamServer(str(path), Recorder) as server:
        server.release = release
        server.received = []
        thread = Thread(target=server.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join(timeout=3)


class ReceiptBridge(TestCase):
    def test_release_switch(self):
        binary = shutil.which('nginx')
        self.assertIsNotNone(binary, 'Nginx is required for the release proxy check')
        with (
            TemporaryDirectory(prefix='a3-receipts-', dir='/tmp') as temporary,
            upstream(Path(temporary) / 'rust.sock', 'rust') as rust,
            upstream(Path(temporary) / 'legacy.sock', 'legacy') as legacy,
        ):
            directory = Path(temporary)
            self.target = directory / 'proxy.sock'
            self.origins = {'rust': rust, 'legacy': legacy}
            # Both upstreams remain live as the same public-side listener reloads.
            (directory / 'nginx.conf').write_text(self.configuration(directory), encoding='utf-8')
            flags = [binary, '-p', str(directory) + '/', '-e', 'stderr', '-c', 'nginx.conf']
            env = {'PATH': os.environ['PATH']}
            self.select(directory, 'legacy', guard=False)
            sp.run(flags + ['-t'], env=env, cwd=directory, check=True, timeout=8)
            process = sp.Popen(flags, env=env, cwd=directory, start_new_session=True)
            try:
                self.worker = self.ready(process, 'legacy')
                for path in CREATIONS:
                    self.forwarded('legacy', 'POST', path, KEY)
                print('Baseline: an unguarded old route forwards all five keyed writes.', flush=True)

                self.switch(directory, process, 'rust', guard=False)
                for path in CREATIONS:
                    self.forwarded('rust', 'POST', path, KEY)
                    self.forwarded('rust', 'POST', path)
                print('Rust route: the original keyed and unkeyed requests reached the upstream.', flush=True)

                self.switch(directory, process, 'legacy', guard=True)
                for path in CREATIONS:
                    self.refused(path)
                    self.forwarded('legacy', 'POST', path)
                # Query strings, trailing separators and decoded route forms still select the same creation.
                self.refused(CREATIONS[0] + '/?from=editor')
                self.refused('/api/v2/projects/42/%74asks/bulk')
                self.refused(CREATIONS[2], key='0')
                self.refused(CREATIONS[4], header='iDeMpOtEnCy-KeY')
                self.forwarded('legacy', 'GET', '/api/v2/notes?per_page=1', KEY)
                self.forwarded('legacy', 'OPTIONS', CREATIONS[2], KEY)
                self.forwarded('legacy', 'PATCH', '/api/v2/tasks/64', KEY)
                self.forwarded('legacy', 'POST', '/api/v2/notes/42/segments', KEY)
                self.forwarded('legacy', 'POST', '/api/v2/ai/automations/48/run', KEY)
                self.forwarded('legacy', 'POST', '/api/v2/compass/spaces', KEY)
                print('Legacy route: keyed creations were refused before either upstream; ordinary traffic was preserved.', flush=True)

                self.switch(directory, process, 'rust', guard=False)
                for path in CREATIONS:
                    self.forwarded('rust', 'POST', path, KEY)
                print('Restored Rust route: all five original keyed writes reached the new upstream again.', flush=True)
            finally:
                if process.poll() is None:
                    process.send_signal(signal.SIGQUIT)
                    try:
                        process.wait(timeout=8)
                    except sp.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait(timeout=4)

    def configuration(self, directory):
        # A root-invoked fixture needs a worker that can reach its mode 0700 directory.
        worker_user = 'user root;' if os.geteuid() == 0 else ''
        return f'''
            {worker_user}
            daemon off;
            worker_processes 1;
            error_log stderr warn;
            pid nginx.pid;
            events {{ worker_connections 64; }}
            http {{
                access_log off;
                client_body_temp_path body;
                proxy_temp_path proxy;
                fastcgi_temp_path fcgi;
                uwsgi_temp_path uwsgi;
                scgi_temp_path scgi;
                include "{HERE}/bridge_receipt_routes.conf";
                upstream rust_release {{ server unix:{directory}/rust.sock; }}
                upstream legacy_release {{ server unix:{directory}/legacy.sock; }}
                server {{
                    listen unix:{self.target};
                    include "{HERE}/bridge_receipt_refusal.conf";
                    location @astering_unavailable {{
                        default_type application/json;
                        add_header Cache-Control no-store always;
                        return 503 '{{"message":"Synthetic upstream unavailable."}}';
                    }}
                    location / {{
                        add_header X-Fixture-Worker $pid always;
                        include "{HERE}/bridge_unavailable.conf";
                        include "{directory}/selection.conf";
                    }}
                }}
            }}
        '''

    def select(self, directory, release, *, guard):
        self.assertTrue(not guard or release == 'legacy')
        snippet = f'include "{HERE}/bridge_legacy_receipts.conf";\n' if guard else ''
        update = directory / 'selection.next'
        update.write_text(f'{snippet}proxy_pass http://{release}_release;\n', encoding='utf-8')
        update.replace(directory / 'selection.conf')

    def switch(self, directory, process, release, *, guard):
        # A first response from the new generation does not prove that the
        # previous worker has finished its graceful shutdown.
        worker_fd = os.pidfd_open(self.worker)
        try:
            self.select(directory, release, guard=guard)
            process.send_signal(signal.SIGHUP)
            current = self.ready(process, release)
            self.assertNotEqual(current, self.worker)
            waiter = select.poll()
            waiter.register(worker_fd, select.POLLIN)
            self.assertTrue(waiter.poll(6000), 'previous proxy worker did not drain')
            self.worker = current
        finally:
            os.close(worker_fd)

    def ready(self, process, release):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            self.assertIsNone(process.poll(), 'private Nginx unexpectedly stopped')
            try:
                status, headers, answer = self.exchange('GET', '/api/v2/info')
                if status == 200 and answer['upstream'] == release:
                    return int(headers['X-Fixture-Worker'])
            except (OSError, KeyError):
                pass
            time.sleep(0.05)
        self.fail(f'Nginx did not select the synthetic {release} upstream')

    def exchange(self, method, path, key=None, header='Idempotency-Key'):
        connection = UnixConnection(self.target)
        headers = {} if key is None else {header: key}
        try:
            connection.request(method, path, body=BODY if method in ('POST', 'PATCH') else None, headers=headers)
            response = connection.getresponse()
            return response.status, response.headers, json.loads(response.read())
        finally:
            connection.close()

    def lengths(self):
        return {name: len(origin.received) for name, origin in self.origins.items()}

    def forwarded(self, release, method, path, key=None):
        counts = self.lengths()
        status, headers, payload = self.exchange(method, path, key)
        self.assertEqual(status, 201 if method == 'POST' else 200)
        self.assertEqual(payload, {'upstream': release})
        self.assertEqual(headers.get_all('Cache-Control'), ['private, no-cache'])
        counts[release] += 1
        self.assertEqual(self.lengths(), counts)
        self.assertEqual(self.origins[release].received[-1], (method, path, key, BODY if method in ('POST', 'PATCH') else b''))

    def refused(self, path, key=KEY, header='Idempotency-Key'):
        counts = self.lengths()
        status, headers, payload = self.exchange('POST', path, key, header)
        self.assertEqual(status, 409, (path, header, payload))
        self.assertEqual(headers.get_all('Content-Type'), ['application/json'])
        self.assertEqual(headers.get_all('Cache-Control'), ['no-store'])
        self.assertEqual(payload['reason'], 'legacy_creation_receipt_unavailable')
        self.assertIn('This request was not forwarded', payload['message'])
        self.assertNotIn(key, payload['message'])
        self.assertEqual(self.lengths(), counts)


if __name__ == '__main__':
    main()
