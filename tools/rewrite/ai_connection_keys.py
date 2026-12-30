"""Verify ordered model credential failover with a real isolated HTTPS peer."""

import json
import os
from pathlib import Path
import secrets
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from agent_lifecycle import API, CHATS, command
from archive_http import cli
from browser_env import browser_env
from private_fixture import private_peer
from private_models import BASE, DOMAIN, MOCK, SETTINGS, SHARES
from private_models_ui import same_origin
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate, sql


def exercise(db, work, host, events, mode, keys):
    files = work / "files"
    files.mkdir()
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    reader = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
    chat = dict(id="pool", kind="chat", protocol="openai-chat", base_url=BASE)
    pin = dict(user_id=owner, connection_id=chat["id"], protocol=chat["protocol"],
               base_url=BASE, address=host, allow_shared=True, ca_pem=(work / "ca.crt").read_text())
    settings = dict(MODEL_PRIVATE_UPSTREAMS=json.dumps([pin]), SUPERADMIN_IDS=str(owner))
    backups = [dict(id="backup-a", api_key=keys[1]), dict(id="backup-b", api_key=keys[2])]
    connection = dict(chat, model="credential-fixture", name="Credential pool")
    config = dict(connections=[dict(connection, api_key=keys[0], fallback_keys=backups)],
                  assistant=chat["id"])

    def send(api, path, result="completed", peer=False, **options):
        body = dict(command(), message="Check the pool.", **options)
        api.request(path + "/messages", body, peer=peer, status=201)
        row = api.idle(path)["turns"][-1] if not peer else wait_peer(api, path)
        assert row["status"] == result, (row["status"], row.get("result", {}).get("error_code"))
        if result == "completed":
            assert row["result"]["reply"] == "The connection is ready."

    with candidate(db, files, **settings) as base:
        api = API(base + "/api", "mapper", "reader")
        saved = api.request(SETTINGS, config)
        assert all(key not in json.dumps(saved) for key in keys)
        ids = [{"id": row["id"]} for row in backups]
        assert saved["connections"][0]["fallback_keys"] == ids
        assert not api.request(SETTINGS, peer=True).get("connections")
        legacy = dict(config, connections=[connection])
        assert api.request(SETTINGS, legacy)["connections"][0]["fallback_keys"] == ids
        for invalid in (
            [dict(id="new", api_key=keys[0])],
            [ids[0], ids[0]],
            [{"id": "unknown"}],
        ):
            api.request(SETTINGS, dict(config, connections=[dict(connection, fallback_keys=invalid)]),
                        status=422)
        api.request(SETTINGS, dict(legacy, connections=[dict(connection, base_url=BASE + "/other")]),
                    status=422)
        assert api.request(SETTINGS)["connections"][0]["fallback_keys"] == ids
        print("PASS protected credential storage, legacy edits, duplicate and endpoint checks")

        assert api.request("/ai/models", chat)["models"] == ["credential-fixture"]
        assert events() == ["ready", "models 0", "models 1", "models 2"]
        assert api.request("/ai/test", {"connection_id": chat["id"]})["text"] == "The connection is ready."
        assert events()[-3:] == ["chat 0", "chat 1", "chat 2"]
        before = len(events())
        api.request("/ai/models", dict(chat, api_key=keys[0]), status=429)
        assert events()[before:] == ["models 0"], "An unsaved key probe used saved backups"
        print("PASS saved catalog and test failover without mixing explicit draft keys")

        path = CHATS + "/" + api.request(CHATS, {"title": "Credential stickiness"}, status=201)["id"]
        before = len(events())
        send(api, path)
        assert events()[before:] == ["chat 0", "chat 1", "chat 2"]
        send(api, path)
        assert events()[before:] == ["chat 0", "chat 1", "chat 2", "chat 2"]

        control = saved["share_controls"][0]
        api.request(SHARES, dict(connection_id=chat["id"], version=control["version"],
                                 recipients=[dict(id=reader, username="reader")],
                                 days=1, allow_automations=False), status=201)
        sharing = api.request(SETTINGS, peer=True)["shared_connections"][0]
        assert "fallback_keys" not in sharing and all(key not in json.dumps(sharing) for key in keys)
        peer_chat = api.request(CHATS, {"title": "Shared credential pool"}, peer=True, status=201)
        before = len(events())
        send(api, CHATS + "/" + peer_chat["id"], peer=True, connection_id=sharing["id"])
        assert events()[before:] == ["chat 0", "chat 1", "chat 2"]
        api.request(path, peer=True, status=404)
        print("PASS ordered conversation failover and independent shared recipient affinity")

    mode.write_text("healthy")
    with candidate(db, files, **settings) as base:
        api = API(base + "/api", "mapper", "reader")
        before = len(events())
        send(api, path)
        new = CHATS + "/" + api.request(CHATS, {"title": "Starts from primary"}, status=201)["id"]
        send(api, new)
        assert events()[before:] == ["chat 2", "chat 0"]

        # A partial model stream and a generic policy denial both stop without failover.
        mode.write_text("interrupt")
        before = len(events())
        send(api, path, "failed")
        assert events()[before:] == ["chat 2"]
        mode.write_text("reject-scope")
        before = len(events())
        send(api, new, "failed")
        assert events()[before:] == ["chat 0"]
        print("PASS durable stickiness, fresh primary and no replay after interrupted streams or generic denial")

        mode.write_text("normal")
        edited = dict(connection, fallback_keys=list(reversed(ids)))
        assert api.request(SETTINGS, dict(config, connections=[edited]))["connections"][0]["fallback_keys"] == ids[::-1]
        newest = CHATS + "/" + api.request(CHATS, {"title": "Reordered backup pool"}, status=201)["id"]
        before = len(events())
        send(api, newest)
        assert events()[before:] == ["chat 0", "chat 2"]
        removed = dict(connection, fallback_keys=[])
        assert not api.request(SETTINGS, dict(config, connections=[removed]))["connections"][0].get("fallback_keys")
        print("PASS order edits apply to new sessions and explicit removal clears backups")


def wait_peer(api, path):
    deadline = monotonic() + 15
    while monotonic() < deadline:
        turns = api.request(path, peer=True)["turns"] or []
        if turns and turns[-1]["status"] != "running":
            return turns[-1]
        sleep(0.1)
    raise TimeoutError("Shared conversation did not finish")


def browser(db, work, web):
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(web).resolve(strict=True)
    assert web.is_relative_to(lab) and (web / "index.html").is_file()
    files = work / "browser-files"
    files.mkdir()
    with candidate(db, files, WEB_ROOT=str(web), **same_origin()) as base:
        for width, locale in ((1440, "en"), (320, "zh-CN")):
            sql(db, f"UPDATE users SET language='{locale}' WHERE username='mapper'")
            subprocess.run(
                ["node", "tests/model-fallback-keys-ui.mjs"],
                cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                input=json.dumps(dict(base=base, username="mapper", password=os.environ["LAB_LOGIN"],
                                      width=width, locale=locale)),
                text=True, timeout=100, check=True,
            )


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        snap = root / "snapshot"
        restore(db, snap, dump("reference", snap))
        cli(db, root, "migrate", "up")
        provider = MOCK.with_name("credential_peer.py").read_text()
        keys = [secrets.token_hex(32) for _ in range(3)]
        documents = dict(keys=json.dumps(keys).encode(), common=MOCK.read_bytes(), token=b"unused")
        with private_peer(root, DOMAIN, provider, documents) as (host, events, mode):
            exercise(db, root, host, events, mode, keys)
        if web := os.environ.get("A3_WEB"):
            browser(db, root, web)
