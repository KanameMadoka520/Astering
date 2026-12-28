"""Independent Dex login on a private network, including the .81 callback.

No accounts from the host, persistent tokens, published ports, external mail or
test-client credentials outside a TemporaryDirectory. Pull the pinned official
image separately. The test only runs an existing copy on the internal lab net.
"""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlsplit
from uuid import uuid4

import bcrypt

from account_flow_openid import spki
from browser_accounts import proxy
from browser_env import browser_env
from compass_flow import loopback
from database_http import certificate
from notice_flow import address
from oidc_legacy import legacy
from oidc_tls import DOMAIN, ISSUER, ID, settings
from preview import preview_root
from restore import ROOT, database, dump, lab, out, restore, verify_lab
from traffic_http import candidate, sql

IMAGE = "ghcr.io/dexidp/dex@sha256:65b72ca0f4b0bf6d4ada84ec21da8851782563404ac7b8f926923d27ceced9ab"


def supplied(fix, work, host):
    flags = settings(fix, work, host)
    policy = json.loads(flags["AUTH_OPENID_PRIVATE_UPSTREAM"])
    policy["jwks_path"] = "/tenant/keys"
    policy.pop("avatar_prefix")
    flags["AUTH_OPENID_PRIVATE_UPSTREAM"] = json.dumps(policy)
    flags["AUTH_OPENID_SYNC_AVATAR"] = "false"
    return flags


@contextmanager
def issuer(root, fix, site, phrase):
    # The parent directory stays mode 0700. The non-root peer sees only its
    # own read-only config, server key and leaf, never the issuer's CA key.
    verify_lab()
    peer = root / "issuer"
    peer.mkdir()
    certificate(
        root,
        root,
        "ca",
        "Disposable lab",
        "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign",
    )
    certificate(
        root,
        root,
        "server",
        "Astering directory",
        "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:"
        + DOMAIN,
    )
    for name in ("server.crt", "server.key"):
        (peer / name).write_bytes((root / name).read_bytes())
    config = dict(
        issuer=ISSUER,
        storage=dict(type="memory"),
        web=dict(https="0.0.0.0:8443", tlsCert="/lab/server.crt", tlsKey="/lab/server.key"),
        logger=dict(level="error"),
        enablePasswordDB=True,
        oauth2=dict(skipApprovalScreen=True),
        staticPasswords=[
            dict(
                email="test@example.com",
                username="test",
                userID=str(uuid4()),
                hash=bcrypt.hashpw(phrase.encode(), bcrypt.gensalt(rounds=10)).decode(),
            )
        ],
        staticClients=[
            dict(
                id="test-internal",
                name="Astering test",
                secret=fix["secret"],
                redirectURIs=[site + "/auth/openid/" + ID],
            )
        ],
    )
    (peer / "local.yaml").write_text(json.dumps(config))
    for file in peer.iterdir():
        os.chown(file, 65532, 65532)
        file.chmod(0o400)
    os.chown(peer, 65532, 65532)
    peer.chmod(0o500)
    container = out(
        "docker",
        "run",
        "-d",
        "--pull",
        "never",
        "--network",
        lab["NETWORK"],
        "--memory=128m",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65532:65532",
        "--mount",
        f"type=bind,src={peer},dst=/lab,readonly",
        "--entrypoint=/usr/local/bin/dex",
        IMAGE,
        "serve",
        "/lab/local.yaml",
    )
    try:
        check = ssl.create_default_context(cafile=str(root / "ca.crt"))
        host = lab["address"](container)
        for _ in range(75):
            try:
                with socket.create_connection((host, 8443), timeout=2) as raw:
                    with check.wrap_socket(raw, server_hostname=DOMAIN):
                        break
            except (ConnectionRefusedError, TimeoutError):
                time.sleep(0.1)
        else:
            raise TimeoutError("Dex did not start")
        yield host
    finally:
        sp.run(["docker", "rm", "-fv", container], stdout=sp.DEVNULL, check=True, timeout=15)


def exercise(root, upstream, site, host, version, phrase, evidence, width):
    with proxy(root, int(urlsplit(site).port), upstream):
        packet = dict(
            site=site,
            issuer=ISSUER,
            host=host,
            callback=ID,
            supplied=phrase,
            pins=[spki(root / name) for name in ("server.crt", "test.pem")],
            width=width,
            version=version,
            output=str(evidence),
        )
        run = sp.run(
            ["node", "tests/account-dex.mjs"],
            cwd=ROOT / "web",
            text=True,
            env=browser_env(evidence.parent, "chromium"),
            input=json.dumps(packet),
            capture_output=True,
            timeout=120,
        )
        if run.returncode:
            # Never include HTTP parameters, the form or login details.
            stage = run.stdout.strip().splitlines()[-1:] or ["startup"]
            stage = stage[0] if re.fullmatch(r"[a-z-]+", stage[0]) else "unknown"
            raise RuntimeError(f"{version} Dex browser failed at {stage}")
        assert run.stdout.strip().endswith("authenticated")


def verify(args, version, folder):
    with TemporaryDirectory(prefix="astering-dex-") as target, database("b") as db:
        work = Path(target)
        files = work / "uploads"
        files.mkdir()
        archive = work / "lab"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        site = "https://" + address()
        fix = {"secret": secrets.token_hex(24), "provider_name": "Dex"}
        phrase = secrets.token_hex(16)
        with issuer(work, fix, site, phrase) as host:
            if version == "legacy":
                with legacy(db, work, files, fix, host, public_url=site + "/") as service:
                    with loopback(urlsplit(service)) as upstream:
                        exercise(work, upstream, site, host, version, phrase, folder, args.width)
            else:
                flags = supplied(fix, work, host)
                with candidate(
                    db,
                    files,
                    **flags,
                    SERVICE_PUBLICURL=site + "/",
                    WEB_ROOT=str(preview_root(args.bundle)),
                ) as upstream:
                    exercise(work, upstream, site, host, version, phrase, folder, args.width)
            assert (
                sql(
                    db,
                    f"SELECT count(*) FROM users WHERE issuer='{ISSUER}' AND NOT is_admin AND email='test@example.com' AND subject<>''",
                )
                == "1"
            )
            print(
                "PASS",
                version,
                args.width,
                "Dex v2.46.1 form, one exchange, one non-admin subject and restored session",
            )


if __name__ == "__main__":
    verify_lab()
    os.umask(0o077)
    cli = argparse.ArgumentParser()
    cli.add_argument("bundle")
    cli.add_argument("evidence")
    cli.add_argument("width", type=int, choices=(320, 390, 1440))
    cli.add_argument("--version", choices=("legacy", "candidate", "both"), default="both")
    args = cli.parse_args()
    assert re.fullmatch(r"dex-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    assert (ROOT / "web/tests/account-dex.mjs").is_file()
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True) / args.evidence
    folder.mkdir()
    for version in ("legacy", "candidate") if args.version == "both" else (args.version,):
        verify(args, version, folder)
