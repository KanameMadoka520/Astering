"""Serve the verified release through Nginx HTTPS in a fresh internal namespace."""

import argparse
from base64 import b64encode
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, HTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
from secrets import token_hex
import signal
import ssl
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from browser_env import browser_env
from bridge_assets import DICTIONARY, LANGUAGES, check_dictionary
from database_http import certificate
from distribution.lab_bundle import select_bundle
from install_from_archive import OPERATOR, ORIGIN, ROOT, Rehearsal, terminate

PROXY = "https://127.0.0.1:14443"
EXAMPLE = ROOT / "docs/rewrite/REVERSE-PROXY.nginx.conf"
MODEL_DOMAIN = "model.reverse-proxy.invalid"
MODEL_BASE = f"https://{MODEL_DOMAIN}:9443/v1"
CONNECTION = "proxy-local-model"
PROMPT = "Check incremental delivery through this proxy."


class ModelPeer(BaseHTTPRequestHandler):
    def log_message(self, _format, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        if (self.path != "/v1/chat/completions" or not 1 <= length <= 32000
                or self.headers.get("Authorization") != f"Bearer {self.server.synthetic_key}"):
            self.send_error(403)
            return
        data = json.loads(self.rfile.read(length))
        if not (data.get("model") == CONNECTION and data.get("stream") is True
                and data["messages"][-1]["role"] == "user" and PROMPT in str(data["messages"][-1]["content"])):
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.frame("First packet is visible", role="assistant")
        self.server.first_packet.touch()
        until = monotonic() + 28
        while not self.server.release_packet.exists() and monotonic() < until:
            sleep(0.05)
        if not self.server.release_packet.exists():
            return
        self.frame(" before the second packet.")
        self.wfile.write(b'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        self.wfile.flush()
        self.server.finished.touch()

    def frame(self, text, **fields):
        frame = {"choices": [{"index": 0, "delta": dict(content=text, **fields)}]}
        self.wfile.write(b"data: " + json.dumps(frame).encode() + b"\n\n")
        self.wfile.flush()


def private_network(address):
    """Docker may select any RFC 1918 pool for the disposable internal bridge."""
    host = ipaddress.IPv4Address(address)
    for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"):
        network = ipaddress.ip_network(cidr)
        if host in network and host not in (network.network_address, network.broadcast_address):
            return network
    raise ValueError("Expected the rehearsal container's private IPv4 address")


def peer(work, address):
    assert work.parent == Path("/tmp") and work.name.startswith("a3-reverse-proxy-")
    private_network(address)
    with HTTPServer((address, 9443), ModelPeer) as server:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(work / "model.crt", work / "model.key")
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        server.synthetic_key = (work / "model-token").read_text()
        for stage in ("first_packet", "release_packet", "finished"):
            setattr(server, stage, work / stage)
        (work / "peer-ready").touch()
        server.serve_forever()


class ProxyTrial(Rehearsal):
    def __init__(self, work, evidence, bundle):
        super().__init__(work, evidence, bundle)
        self.model_key, self.reader_password = token_hex(24), token_hex(22)
        self.redactions += [self.model_key, self.reader_password]
        self.users = []
        self.model_ip = None

    def app_options(self, name):
        options = super().app_options(name)
        options[options.index("ASTERING_SERVICE_PUBLICURL=" + ORIGIN + "/")] = "ASTERING_SERVICE_PUBLICURL=" + PROXY + "/"
        settings = {
            "SERVICE_IPEXTRACTIONMETHOD": "xff",
            "SERVICE_TRUSTEDPROXIES": "127.0.0.1/32",
            "MODULES": "time_tracking",
        }
        if self.model_ip:
            settings["MODEL_PRIVATE_UPSTREAMS"] = json.dumps([
                dict(user_id=self.users[0]["uid"], connection_id=CONNECTION, protocol="openai-chat",
                     base_url=MODEL_BASE, address=self.model_ip, ca_pem=(self.work / "ca.crt").read_text()),
            ])
        for key, value in settings.items():
            options.extend(("-e", f"ASTERING_{key}={value}"))
        return options

    def redact(self, text):
        return re.sub(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]+=*", "Bearer [redacted]", super().redact(text))

    def curl(self, path, *, headers=(), insecure=False, want_code=0):
        response_headers = self.work / "headers"
        body = self.work / "body"
        # curl can leave an older output file in place for a bodyless 304.
        body.unlink(missing_ok=True)
        command = ["nsenter", "--target", str(self.net_pid), "--net", "--", "curl", "--noproxy", "*",
                   "--silent", "--show-error", "--max-time", "8", "--dump-header", str(response_headers),
                   "--output", str(body), "--write-out", "%{http_code}"]
        # A separate request exercises the system trust store without our CA.
        if not insecure:
            command.extend(("--cacert", str(self.work / "ca.crt")))
        for key, value in headers:
            command.extend(("--header", f"{key}: {value}"))
        result = subprocess.run(command + [PROXY + path], text=True, capture_output=True, timeout=12, env=self.env)
        assert result.returncode == want_code, self.redact(result.stderr)
        if want_code:
            return int(result.stdout)
        fields = {}
        for line in response_headers.read_text().splitlines()[1:]:
            if ":" in line:
                key, value = line.split(":", 1)
                fields.setdefault(key.lower(), []).append(value.strip())
        return int(result.stdout), {key: ", ".join(values) for key, values in fields.items()}, body.read_bytes() if body.exists() else b""

    def verify_static(self, record):
        assert self.curl("/", insecure=True, want_code=60) == 0
        for _ in range(50):
            if self.curl("/ready")[0] == 200:
                break
            sleep(0.15)
        else:
            raise RuntimeError("Archive readiness through Nginx timed out")
        code, headers, index = self.curl("/")
        assert code == 200 and "text/html" in headers["content-type"] and headers["cache-control"] == "no-cache"
        assert sha256(index).hexdigest() == record["files"]["site/index.html"]["sha256"]
        code, headers, version = self.curl("/web-version.json")
        assert code == 200 and headers["cache-control"] == "no-store"
        assert json.loads(version) == {"version": record["version"]}
        code, headers, deep = self.curl("/tasks/1")
        assert code == 200 and headers["cache-control"] == "no-cache" and deep == index
        asset = re.search(rb'src="(/assets/[^"/]+[.]js)"', index)[1].decode()
        variants = {}
        for encoding, suffix in (("identity", ""), ("gzip", ".gz"), ("br", ".br")):
            code, headers, body = self.curl(asset, headers=[("Accept-Encoding", encoding)])
            assert code == 200 and headers["cache-control"] == "public, max-age=31536000, immutable"
            assert "accept-encoding" in headers["vary"].lower()
            assert headers.get("content-encoding", "identity") == encoding
            assert sha256(body).hexdigest() == record["files"]["site" + asset + suffix]["sha256"]
            variants[encoding] = len(body)
            if encoding == "identity":
                conditional = [("If-Modified-Since", headers["last-modified"])]
                code, fields, empty = self.curl(asset, headers=conditional)
                assert code == 304 and not empty and "immutable" in fields.get("cache-control", ""), (
                    code, len(empty), fields.get("cache-control"),
                )
        self.verify_modules(record)
        dictionaries = {}
        for name, metadata in record["files"].items():
            path = name.removeprefix("site/")
            match = DICTIONARY.fullmatch(path)
            if not match:
                continue
            code, fields, body = self.curl("/" + path, headers=[("Accept-Encoding", "identity")])
            assert code == 200 and fields["content-type"].split(";")[0] == "application/json", path
            assert "set-cookie" not in fields and fields["cache-control"] == "no-cache", path
            assert sha256(body).hexdigest() == metadata["sha256"], path
            check_dictionary(path, body)
            assert match[1] not in dictionaries, path
            dictionaries[match[1]] = len(body)
        if dictionaries:
            assert set(dictionaries) == LANGUAGES
            print("PASS external language packs over HTTPS", len(dictionaries), flush=True)
        for missing in ("/assets/missing-Ab123456.js", "/assets/fr-FR-missing0.json",
                        asset + ".br", "/api/v2/invalid-install-probe"):
            code, fields, body = self.curl(missing)
            assert code == 404 and "text/html" not in fields.get("content-type", "") and body != index
            assert fields.get("cache-control", "no-store") == "no-store"
        (self.evidence / "static.json").write_text(json.dumps(dict(asset_bytes=variants, conditional_status=304,
            untrusted_tls_rejected=True, web_index_matches_archive=True, deep_link_returns_index=True,
            missing_paths_status=404, release=self.bundle.revision, language_bytes=dictionaries,
            archive_sha256=self.bundle.digest), indent=2) + "\n")
        print("TLS CA validation, packaged index, history fallback and exact identity/gzip/Brotli plus 304 passed", flush=True)

    def verify_modules(self, record):
        # A healthy index alone cannot prove that a lazy route can load.
        files = record["files"]
        tested = {"identity": 0, "gzip": 0, "br": 0}
        for name in sorted(files):
            if not name.startswith("site/assets/") or not name.endswith((".js", ".css")):
                continue
            formats = {"text/css"} if name.endswith(".css") else {"text/javascript", "application/javascript"}
            for encoding, suffix in (("identity", ""), ("gzip", ".gz"), ("br", ".br")):
                if name + suffix not in files:
                    continue
                code, fields, body = self.curl(name.removeprefix("site"), headers=[("Accept-Encoding", encoding)])
                assert code == 200 and fields["content-type"].split(";")[0] in formats, (name, code)
                assert "set-cookie" not in fields and "immutable" in fields["cache-control"], name
                assert fields.get("content-encoding", "identity") == encoding, (name, encoding)
                assert sha256(body).hexdigest() == files[name + suffix]["sha256"], (name, encoding)
                tested[encoding] += 1
        assert all(tested.values())
        print("PASS all installed JS and CSS over HTTPS", json.dumps(tested, sort_keys=True), flush=True)

    def certificates(self):
        certificate(self.work, self.work, "ca", "Isolated installation CA",
                    "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign")
        for name, san in (("proxy", "IP:127.0.0.1"), ("model", "DNS:" + MODEL_DOMAIN)):
            certificate(self.work, self.work, name, "Isolated " + name,
                        "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=" + san)

    @contextmanager
    def process(self, *args):
        cmd = ["nsenter", "--target", str(self.net_pid), "--net", "--", *args]
        with subprocess.Popen(cmd, cwd=self.work, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.PIPE, text=True, env=self.env) as proc:
            try:
                yield proc
            finally:
                if proc.poll() is None:
                    proc.terminate()
                try:
                    _, error = proc.communicate(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    _, error = proc.communicate()
                if proc.returncode not in (0, -signal.SIGTERM):
                    print(self.redact(error[-1000:]), flush=True)

    @contextmanager
    def proxy(self):
        site = EXAMPLE.read_text().replace("listen 443 ssl;", "listen 127.0.0.1:14443 ssl;")
        site = site.replace("aster.example.test", "127.0.0.1")
        site = site.replace("/etc/astering/tls/fullchain.pem", "proxy.crt").replace("/etc/astering/tls/key.pem", "proxy.key")
        config = """
daemon off;
master_process off;
error_log stderr error;
pid nginx.pid;
events { worker_connections 128; }
http {
  access_log off;
  client_body_temp_path body-tmp;
  proxy_temp_path proxy-tmp;
  fastcgi_temp_path fcgi-tmp;
  uwsgi_temp_path uwsgi-tmp;
  scgi_temp_path scgi-tmp;
""" + site + "}\n"
        (self.work / "isolated.conf").write_text(config)
        nginx = ("nginx", "-p", str(self.work) + "/", "-e", "stderr", "-c", "isolated.conf")
        self.in_network(*nginx, "-t")
        with self.process(*nginx) as proc:
            for _ in range(40):
                assert proc.poll() is None, "Isolated Nginx exited"
                # Readiness is an actual TLS request through Nginx, not a local service probe.
                try:
                    if self.curl("/ready")[0] == 200:
                        break
                except AssertionError:
                    pass
                sleep(0.1)
            else:
                raise TimeoutError("Isolated Nginx could not proxy readiness")
            yield

    def browsers(self, lab):
        key = subprocess.check_output(["openssl", "x509", "-in", str(self.work / "proxy.crt"), "-pubkey", "-noout"])
        der = subprocess.check_output(["openssl", "pkey", "-pubin", "-outform", "DER"], input=key)
        data = dict(base=PROXY, users=self.users, evidence=str(self.evidence),
                    spki=b64encode(sha256(der).digest()).decode(), peer=str(self.work), prompt=PROMPT,
                    model=dict(id=CONNECTION, name="Isolated proxy model", model=CONNECTION, kind="chat",
                               protocol="openai-chat", base_url=MODEL_BASE, api_key=self.model_key))
        env = browser_env(lab, "chromium")
        env["NODE_EXTRA_CA_CERTS"] = str(self.work / "ca.crt")
        return self.in_network("node", str(ROOT / "web/tests/installed-proxy.mjs"), data=json.dumps(data),
                               env=env, timeout=125)

    def run(self, lab, record):
        with self.postgres():
            self.certificates()
            (self.work / "model-token").write_text(self.model_key)
            with self.app("provision", "/bin/sleep", ["infinity"]) as cli:
                self.docker("exec", cli, "/runtime/astering", "migrate", "init")
                for name, password in ((OPERATOR, self.operator_password), ("proxy-reader", self.reader_password)):
                    email = name + "@example.test"
                    self.docker("exec", "-i", cli, "/runtime/astering", "user", "create", "-u", name,
                                "-e", email, "--language", "en", "--password-stdin", data=password + "\n")
                    user = json.loads(self.docker("exec", cli, "/runtime/astering", "user", "list", f"--email={email}"))
                    self.users.append(dict(username=name, password=password, uid=user["id"]))
            assert self.sql("SELECT count(*) FROM users WHERE NOT is_admin;") == "2"
            networks = self.inspect(self.pg_name)["NetworkSettings"]["Networks"]
            assert set(networks) == {self.net}
            self.model_ip = networks[self.net]["IPAddress"]
            print("Isolated model network pool", private_network(self.model_ip), flush=True)
            with self.process("python3", "-Bu", str(Path(__file__).resolve()), "--peer", str(self.work), self.model_ip) as model:
                for _ in range(40):
                    assert model.poll() is None
                    if (self.work / "peer-ready").exists():
                        break
                    sleep(0.1)
                else:
                    raise TimeoutError("Private model did not start")
                with self.app("web", "/runtime/astering", ["web"]) as app:
                    with self.proxy():
                        self.verify_static(record)
                        print(self.browsers(lab).strip(), flush=True)
                        assert (self.work / "first_packet").exists() and (self.work / "finished").exists()
                    self.docker("stop", "-t", "18", app, timeout=25)
                    assert self.inspect(app)["State"]["ExitCode"] == 0
            assert self.sql("SELECT count(*) FROM tasks;") == "1"
            assert self.sql("SELECT count(*) FROM sessions WHERE ip_address IS DISTINCT FROM '127.0.0.1';") == "0"
            assert int(self.sql("SELECT count(*) FROM sessions;")) >= 3


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", nargs="?")
    parser.add_argument("--peer", nargs=2, metavar=("WORK", "ADDRESS"), help=argparse.SUPPRESS)
    args, bundle = select_bundle(parser)
    if args.peer:
        return peer(Path(args.peer[0]), args.peer[1])
    assert re.fullmatch(r"reverse-proxy[0-9]+[a-z]", args.name or "") and os.geteuid() == 0
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.name
    evidence.mkdir()
    status = 1
    try:
        with TemporaryDirectory(prefix="a3-reverse-proxy-", dir="/tmp") as tmp:
            trial = ProxyTrial(Path(tmp), evidence, bundle)
            release = trial.extract(lab)
            trial.run(lab, release)
        status = 0
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
