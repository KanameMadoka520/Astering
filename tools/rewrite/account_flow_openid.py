"""Rehearse real HTTPS issuer form navigation, consent and OpenID callbacks in both builds."""

import argparse
from base64 import b64encode
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from uuid import uuid4

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import requests

from browser_accounts import proxy
from browser_env import browser_env
from compass_flow import loopback
from notice_flow import address
from notebook import terminate
from oidc_browser import challenge
from oidc_legacy import legacy
from oidc_tls import DOMAIN, fixture, ID, image, ISSUER, MOCK, settings
from preview import preview_root
from private_fixture import private_peer
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate, sql


AUTHORIZATION_FORM = r"""
from html import escape
from secrets import token_urlsafe

pending = {}

class BrowserPeer(Peer):
    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path != "/tenant/authorize":
            return super().do_GET()
        assert self.validate()
        cfg = json.loads(Path("settings").read_text())
        query = urllib.parse.parse_qs(parsed.query)
        if (query.get("client_id") != ["test-internal"] or query.get("response_type") != ["code"]
                or query.get("redirect_uri") != [cfg["redirect"]] or len(query.get("state", [])) != 1):
            return self.send_error(400)
        ticket = token_urlsafe(24)
        pending[ticket] = query["state"][0]
        self.form(ticket)
        print("authorization-page")

    def form(self, ticket, failed=False):
        error = '<p role="alert">Account or password did not match.</p>' if failed else ''
        markup = f'''<!doctype html><html lang="en"><meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <meta name="referrer" content="no-referrer"><title>Lab directory</title>
            <style>
                body {{ font: 1rem system-ui; margin: 20px; }}
                main {{ max-width: 24rem; margin-inline: auto; }}
                label, input {{ display: block; width: 100%; }}
                input, button {{ box-sizing: border-box; padding: 10px; font: inherit; margin: 4px 0 12px; }}
            </style>
            <main><h1>Log in to your directory</h1>{error}
            <form method="post" action="/tenant/authorize">
                <input type="hidden" name="ticket" value="{escape(ticket)}">
                <label>Directory account<input name="login" autocomplete="username" required></label>
                <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
                <button>Sign in and continue</button>
                <button name="decision" value="deny" formnovalidate>Decline access</button>
            </form></main></html>'''
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(markup.encode())

    def do_POST(self):
        if self.path != "/tenant/authorize":
            return super().do_POST()
        assert self.validate()
        size = int(self.headers["Content-Length"])
        if not 0 < size < 2048:
            return self.send_error(400)
        data = urllib.parse.parse_qs(self.rfile.read(size).decode())
        ticket = data.get("ticket", [""])[0]
        if ticket not in pending:
            return self.send_error(400)
        cfg = json.loads(Path("settings").read_text())
        if data.get("decision") == ["deny"]:
            state = pending.pop(ticket)
            self.return_to_site(cfg, dict(error="access_denied", state=state,
                                          error_description="Untrusted synthetic provider text"))
            print("authorization-declined")
            return
        if data.get("login") != ["lab-directory"] or data.get("password") != [cfg["form_password"]]:
            print("rejected-form")
            return self.form(ticket, failed=True)
        state = pending.pop(ticket)
        assert len(cfg["grants"]) == 1
        code = next(iter(cfg["grants"]))
        self.return_to_site(cfg, dict(code=code, state=state))
        print("authorization-return")

    def return_to_site(self, cfg, result):
        self.send_response(303)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Location", cfg["redirect"] + "?" + urllib.parse.urlencode(result))
        self.end_headers()
"""


def spki(path):
    pem = subprocess.check_output(["openssl", "x509", "-in", str(path), "-pubkey", "-noout"])
    der = subprocess.check_output(["openssl", "pkey", "-pubin", "-outform", "DER"], input=pem)
    return b64encode(sha256(der).digest()).decode()


def browser(args, folder, version, root, site, upstream, host, fix, key, output):
    with proxy(root, int(urlsplit(site).port), upstream):
        with requests.Session() as client:
            client.trust_env = False
            response = client.get(site + "/api/v2/info", verify=str(root / "test.pem"), timeout=8)
            assert response.status_code == 200
            providers = response.json()["auth"]["openid_connect"]["providers"]
            assert len(providers) == 1 and providers[0]["key"] == ID, "site advertises the isolated issuer"
        node = subprocess.Popen(
            ["node", "tests/account-flow-openid.mjs"], cwd=ROOT / "web",
            env=browser_env(folder, "chromium"), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True,
        )
        try:
            payload = dict(site=site, issuer=ISSUER, host=host, pins=[spki(root / name) for name in
                           ("server.crt", "test.pem")], supplied=fix["form_password"],
                           width=args.width, version=version, output=str(output), avatar=args.avatar, denied=args.denied)
            if args.bookmark:
                payload["bookmark"] = "/" + args.bookmark
                payload["expectHome"] = args.expect_lost_bookmark
            if args.local_after_decline:
                payload["localPassword"] = os.environ["LAB_LOGIN"]
            node.stdin.write(json.dumps(payload) + "\n")
            node.stdin.flush()
            path = root / "peer" / "settings"
            for wanted in (("complete",) if args.local_after_decline else ("prepare", "complete")):
                if not select.select([node.stdout], [], [], 45)[0]:
                    raise TimeoutError("browser timed out at " + wanted)
                step, _, value = node.stdout.readline().strip().partition(" ")
                if step != wanted:
                    safe = value if step == "failed" and re.fullmatch(r"[a-z-]+", value) else wanted
                    raise RuntimeError("browser assertion failed at " + safe)
                if step == "prepare":
                    if value == "-" and version == "legacy":
                        snapshot = {**fix, "grants": {uuid4().hex: fix["grants"]["legacy"]}}
                        path.with_suffix(".tmp").write_text(json.dumps(snapshot))
                        path.with_suffix(".tmp").replace(path)
                    else:
                        challenge(fix, key, path, value)
                    node.stdin.write("ready\n")
                    node.stdin.flush()
            assert node.wait(timeout=12) == 0
        finally:
            if node.poll() is None:
                node.terminate()
                node.wait(timeout=12)


def run_version(args, folder, evidence, version):
    with TemporaryDirectory(prefix="a3-device-openid-") as directory, database("b") as db:
        root = Path(directory)
        files = root / "files"
        files.mkdir()
        archive = root / "reference"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        site = "https://" + address()
        key = Ed25519PrivateKey.generate()
        fix = {**fixture(key), "form_password": uuid4().hex, "redirect": site + "/auth/openid/" + ID}
        if args.avatar:
            fix["grants"]["legacy"] = fix["grants"]["start"]
        program = MOCK.replace('http=HTTPServer(("0.0.0.0",8443),Peer)',
                               AUTHORIZATION_FORM + '\nhttp=HTTPServer(("0.0.0.0",8443),BrowserPeer)')
        assert program != MOCK
        documents = dict(image=image(), settings=json.dumps(fix).encode())
        output = evidence / version
        output.mkdir()
        with private_peer(root, DOMAIN, program, documents) as (host, events, _mode):
            if version == "legacy":
                with legacy(db, root, files, fix, host, public_url=site + "/") as service:
                    with loopback(urlsplit(service)) as upstream:
                        browser(args, folder, version, root, site, upstream, host, fix, key, output)
            else:
                with candidate(db, files, **settings(fix, root, host), SERVICE_PUBLICURL=site + "/",
                               WEB_ROOT=str(preview_root(args.bundle))) as upstream:
                    try:
                        browser(args, folder, version, root, site, upstream, host, fix, key, output)
                    except (RuntimeError, TimeoutError):
                        if args.avatar:
                            print("isolated avatar fetch count", events().count("portrait"))
                        raise
            seen = events()
            if args.local_after_decline:
                assert seen.count("authorization-page") == seen.count("authorization-declined") == 1
                assert seen.count("authorization-return") == seen.count("exchange") == 0
                assert sql(db, f"SELECT count(*) FROM users WHERE issuer='{ISSUER}'") == "0"
                print(version, args.width, "PASS denial followed by local login at the original destination")
                return
            assert seen.count("authorization-page") == (2 if args.denied else 1)
            assert seen.count("authorization-declined") == int(args.denied)
            assert seen.count("authorization-return") == 1
            assert seen.count("rejected-form") == seen.count("exchange") == 1
            assert "unexpected" not in seen
            assert sql(db, f"SELECT count(*) FROM users WHERE issuer='{ISSUER}'") == "1"
            print(version, args.width, "PASS real TLS form rejection, approval, callback and one synthetic account")
            if args.avatar:
                assert seen.count("portrait") == 1
                assert sql(db, """SELECT count(*) FROM users u JOIN files f ON f.id=u.avatar_file_id
                              AND f.created_by_id=u.id WHERE u.username='fixture-agent'
                              AND u.avatar_provider='openid' AND f.mime='image/png'""") == "1"
                print(version, args.width, "PASS one authorized profile fetch and one stored portrait")


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("width", type=int, choices=(320, 1440))
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    parser.add_argument("--bookmark", choices=("teams", "automations"))
    parser.add_argument("--expect-lost-bookmark", action="store_true",
                        help="Reproduce the previous candidate's fallback to the home page")
    parser.add_argument("--avatar", action="store_true", help="check the candidate's verified issuer portrait")
    parser.add_argument("--denied", action="store_true", help="decline the first issuer request and try again")
    parser.add_argument("--local-after-decline", action="store_true", help="after declining, sign in with a lab account")
    args = parser.parse_args()
    if args.bookmark and (args.version != "candidate" or args.avatar):
        parser.error("--bookmark requires --version candidate without --avatar")
    if args.expect_lost_bookmark and not args.bookmark:
        parser.error("--expect-lost-bookmark requires --bookmark")
    if args.avatar and args.version != "candidate":
        parser.error("--avatar requires --version candidate for the explicit private issuer policy")
    if args.local_after_decline and (args.version != "candidate" or args.width != 320 or not args.denied or args.avatar):
        parser.error("--local-after-decline requires --denied, --version candidate, and width 320")
    verify_lab()
    assert re.fullmatch(r"account-flow-openid-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = folder / args.evidence
    evidence.mkdir()
    for version in (("legacy", "candidate") if args.version == "both" else (args.version,)):
        run_version(args, folder, evidence, version)
