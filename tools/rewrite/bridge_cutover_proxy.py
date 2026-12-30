"""Local Unix-socket Nginx with observable, drained generations for the cutover probe."""

from contextlib import contextmanager
from dataclasses import dataclass
from http.client import HTTPException
from ipaddress import ip_address
import json
import os
from pathlib import Path
import select
import shutil
import signal
import subprocess
from time import monotonic, sleep
from urllib.parse import urlsplit

from bridge_receipts_test import UnixConnection

HERE = Path(__file__).resolve().parent


@dataclass(frozen=True)
class Response:
    status_code: int
    headers: object
    content: bytes
    upstream_status: str

    def json(self):
        return json.loads(self.content)


class Proxy:
    def __init__(self, work):
        nginx = shutil.which("nginx")
        if nginx is None:
            raise RuntimeError("Nginx is required")
        self.work = work
        self.socket = work / "edge.sock"
        self.trace = work / "edge.log"
        self.flags = [nginx, "-p", str(work) + "/", "-e", "stderr", "-c", "nginx.conf"]
        self.env = {"PATH": os.environ["PATH"]}
        self.offset = 0
        worker = "user root;" if os.geteuid() == 0 else ""
        (work / "nginx.conf").write_text(f'''
            {worker}
            daemon off;
            worker_processes 1;
            worker_shutdown_timeout 5s;
            pid nginx.pid;
            error_log stderr warn;
            events {{ worker_connections 64; }}
            http {{
                log_format fixture '$status|$upstream_status|$pid';
                access_log "{self.trace}" fixture;
                client_body_temp_path body;
                proxy_temp_path proxy;
                fastcgi_temp_path fastcgi;
                uwsgi_temp_path uwsgi;
                scgi_temp_path scgi;
                include "{HERE}/bridge_receipt_routes.conf";
                server {{
                    listen unix:{self.socket};
                    include "{HERE}/bridge_receipt_refusal.conf";
                    location @astering_unavailable {{
                        default_type application/json;
                        add_header Cache-Control no-store always;
                        return 503 '{{"message":"Synthetic upstream unavailable."}}';
                    }}
                    include "{work}/selection.conf";
                }}
            }}
        ''')

    def configure(self, mode, base=None):
        assert mode in {"maintenance", "rust", "legacy", "legacy-control"}
        if mode == "maintenance":
            assert base is None
            contents = "error_page 503 = @astering_unavailable; return 503;"
        else:
            target = urlsplit(base)
            address = ip_address(target.hostname)
            assert (target.scheme == "http" and target.path == "/api" and target.port
                    and not target.username and not target.password and not target.query
                    and not target.fragment and address.version == 4 and address.is_private)
            if mode == "rust":
                assert address.is_loopback
            else:
                assert not address.is_loopback and target.port == 3456
            guard = f'include "{HERE}/bridge_legacy_receipts.conf";' if mode == "legacy" else ""
            contents = f'''
                include "{HERE}/bridge_unavailable.conf";
                {guard}
                proxy_set_header Host $http_host;
                proxy_http_version 1.1;
                proxy_pass http://{address}:{target.port};
            '''
        pending = self.work / "selection.next"
        pending.write_text(f'''
            location = /__cutover_worker {{
                access_log off;
                add_header X-Fixture-Worker $pid always;
                return 200 '{mode}';
            }}
            location / {{ {contents} }}
        ''')
        pending.replace(self.work / "selection.conf")
        subprocess.run(self.flags + ["-t"], env=self.env, cwd=self.work, check=True, timeout=8,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    def exchange(self, verb, path, body=None, headers=None):
        connection = UnixConnection(self.socket)
        connection.timeout = 12
        try:
            connection.request(verb, path, body, headers or {})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def ready(self, mode, old=None):
        deadline = monotonic() + 6
        while monotonic() < deadline:
            assert self.process.poll() is None, "Private Nginx stopped"
            try:
                status, headers, body = self.exchange("GET", "/__cutover_worker")
                if status == 200 and body == mode.encode():
                    pid = int(headers["X-Fixture-Worker"])
                    if pid != old:
                        return pid
            except (OSError, HTTPException):
                pass
            sleep(0.03)
        raise RuntimeError(f"Nginx did not select {mode}")

    @contextmanager
    def running(self):
        self.configure("maintenance")
        self.process = subprocess.Popen(self.flags, env=self.env, cwd=self.work, start_new_session=True)
        try:
            self.worker = self.ready("maintenance")
            yield self
        finally:
            if self.process.poll() is None:
                self.process.send_signal(signal.SIGQUIT)
                try:
                    self.process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    os.killpg(self.process.pid, signal.SIGKILL)
                    self.process.wait(timeout=4)

    def switch(self, mode, base=None):
        with_pid = os.pidfd_open(self.worker)
        try:
            self.configure(mode, base)
            self.process.send_signal(signal.SIGHUP)
            current = self.ready(mode, self.worker)
            waiter = select.poll()
            waiter.register(with_pid, select.POLLIN)
            assert waiter.poll(6000), "Previous Nginx worker did not drain"
            self.worker = current
        finally:
            os.close(with_pid)

    @contextmanager
    def serving(self, mode, base):
        self.switch(mode, base)
        try:
            yield
        finally:
            self.switch("maintenance")
            response = self.request("GET", "/info")
            assert response.status_code == 503 and response.upstream_status == "-"

    def request(self, method, path, body=None, headers=None):
        status, response_headers, content = self.exchange(method, "/api/v2" + path, body, headers)
        # Nginx may finish writing the log just after the client reads the body.
        deadline = monotonic() + 3
        while monotonic() < deadline:
            with self.trace.open("rb") as trace:
                trace.seek(self.offset)
                line = trace.readline()
                if line.endswith(b"\n"):
                    self.offset = trace.tell()
                    result, upstream, pid = line.decode().strip().split("|")
                    assert int(result) == status and int(pid) == self.worker
                    return Response(status, response_headers, content, upstream)
            sleep(0.01)
        raise RuntimeError("No proxy trace for the completed synthetic request")
