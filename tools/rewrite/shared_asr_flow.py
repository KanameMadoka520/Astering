"""Verify that explicit speech defaults follow the recipient across browser tabs."""

import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from arona_legacy import assert_private_containers
from browser_env import browser_env
from notebook_parity import BASE as LEGACY_BASE, DOMAIN as LEGACY_DOMAIN, legacy_with_model
from private_fixture import private_peer
from private_models import BASE, DOMAIN, SETTINGS, SHARES
from private_models_ui import same_origin
from private_realtime import CHECKSUM, PACKAGE, PEER
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


@contextmanager
def application(args, db, work, files, address, owner, connections):
    if args.legacy:
        assert_private_containers(work / "peer")
        with legacy_with_model(db, work, files, address, owner) as site:
            assert_private_containers(work / "peer", files)
            print("PASS .81 and the TLS peer have no external route or published ports", flush=True)
            yield site
            assert_private_containers(work / "peer", files)
        return
    cli(db, files, "migrate", "up")
    assert sql(db, "SELECT to_regprocedure('astering_realtime_signal()') IS NOT NULL") == "t"
    roots = (work / "ca.crt").read_text()
    private = [
        dict(user_id=owner, connection_id=c["id"], base_url=BASE, protocol=c["protocol"],
             address=address, ca_pem=roots, allow_shared=True)
        for c in connections
    ]
    with candidate(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps(private),
                   SUPERADMIN_IDS=str(owner), WEB_ROOT=str(args.web), **same_origin()) as site:
        yield site


def exercise(args, lab, db, work, address, events, key):
    files = work / "files"
    files.mkdir()
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    reader = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
    locale = "zh-CN" if args.zh else "en"
    sql(db, f"UPDATE users SET language='{locale}' WHERE username='reader'")
    connections = [
        dict(id="lecture", name="Lecture speech", protocol="openai-realtime", model="gpt-live-transcribe"),
        dict(id="office", name="Office speech", protocol="dashscope-asr", model="paraformer-realtime-v2"),
    ]
    for row in connections:
        row.update(kind="transcription", base_url=LEGACY_BASE if args.legacy else BASE, api_key=key)
    with application(args, db, work, files, address, owner, connections) as site:
        req, grantor, recipient = clients(site + "/api", ("mapper", "reader"))
        try:
            req(SETTINGS, {"connections": connections, "transcription": "lecture"})
            req(SETTINGS, {
                "connections": [dict(id="editor", name="Chat editor", kind="chat", model="editor",
                                     protocol="openai-chat", base_url=connections[0]["base_url"])],
                "assistant": "editor",
            }, who=recipient)
            for entry in req(SETTINGS)["share_controls"]:
                grant = dict(connection_id=entry["connection_id"], version=entry["version"],
                             recipients=[dict(id=reader, username="reader")], days=1, allow_automations=False)
                assert req(SHARES, grant, status=201)["added"] == 1
            shared = {entry["name"]: entry["id"] for entry in req(SETTINGS, who=recipient)["shared_connections"]}
            chat = req("/ai/conversations", {"title": "Synthetic previous conversation"}, who=recipient, status=201)
            note = req("/notes", {"title": "Synthetic note", "content": "Keep note text"}, who=recipient, status=201)
            assert events() == ["ready"]
            subprocess.run(
                ["node", "tests/shared-asr-flow.mjs"], cwd=ROOT / "web",
                env=browser_env(lab, args.engine),
                input=json.dumps(dict(site=site, width=args.width, zh=args.zh, chat=chat["id"], note=note["id"],
                                      legacy=args.legacy, verify_open=args.verify_open, verify_active=args.verify_active,
                                      receiver=reader,
                                      lecture=shared["Lecture speech"], office=shared["Office speech"],
                                      password=os.environ["LAB_LOGIN"])),
                text=True, timeout=100, check=True,
            )
            final = {entry["name"]: entry["id"] for entry in req(SETTINGS, who=recipient)["shared_connections"]}
            assert final["Office speech"] == shared["Office speech"]
            if not args.legacy:
                assert final["Lecture speech"] != shared["Lecture speech"]
            assert req(f"/notes/{note['id']}", who=recipient)["content"] == "Keep note text"
            received = events()
            assert [event for event in received if event.startswith("handshake ")] == ["handshake dash"] * (
                2 if args.verify_active else 1
            )
            transmitted = [int(event.split()[-1]) for event in received if event.startswith("finished dash ")]
            assert len(transmitted) == 1 and transmitted[0] > 15500
            assert "unexpected request" not in received
            print("PASS one authorized provider received audio after the recipient changed the default", flush=True)
        finally:
            grantor.close()
            recipient.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("engine", choices=("chromium", "webkit", "firefox"))
    parser.add_argument("width", type=int, choices=(320, 390, 1366))
    parser.add_argument("--zh", action="store_true")
    parser.add_argument("--legacy", action="store_true")
    parser.add_argument("--verify-open", action="store_true")
    parser.add_argument("--verify-active", action="store_true")
    args = parser.parse_args()
    if args.verify_active and (not args.verify_open or args.legacy):
        parser.error("--verify-active requires --verify-open on the candidate")
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    if not args.legacy:
        args.web = args.web.resolve(strict=True)
        assert args.web.is_relative_to(lab) and (args.web / "index.html").is_file()
        assert not any(path.is_symlink() for path in args.web.rglob("*"))
    wheel = (lab / PACKAGE).read_bytes()
    assert sha256(wheel).hexdigest() == CHECKSUM
    key = token_hex(24)
    with database("b") as db, TemporaryDirectory(prefix="a3-shared-asr-") as directory:
        work = Path(directory)
        archive = work / "fixture"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        domain = LEGACY_DOMAIN if args.legacy else DOMAIN
        program = PEER.read_text()
        if args.legacy:
            # The reused notebook launcher maps only this single private hostname.
            original = f'HOST = "{DOMAIN}:8443"'
            assert program.count(original) == 1
            program = program.replace(original, f'HOST = "{domain}:8443"')
        with private_peer(work, domain, program, {"token": key.encode(), "library": wheel}) as peer:
            exercise(args, lab, db, work, peer[0], peer[1], key)
