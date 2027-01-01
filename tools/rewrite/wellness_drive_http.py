"""Upgrade an isolated 3.6.0 meal journal and check the same photos in Drive.

Usage: tools/rewrite/lab run python3 -Bu tools/rewrite/wellness_drive_http.py
Supply the compiled v3.6.0 binary at server/target/prior/astering.
"""
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import requests

from drive_scale_stress import backend, cli, config
from postgres_versions import database
from restore import ROOT, candidate_binary, verify_lab
from storage_conversations import Corpus, chat
from wellness_http import Journal, ENTRIES, entry, distinct_photo, upload_photo, grant

DAY = "2024-06-07"
FILES = "/drive/files"


def early_images(root, owner):
    """Pre-Drive synthetic chat. A private context by itself is not a download grant."""
    data = Corpus(root, owner)
    photos = data.dir / "attachments"
    photos.mkdir()

    def sealed(path, plain, label):
        nonce = os.urandom(12)
        path.write_bytes(nonce + data.storage.encrypt(nonce, plain, label.encode()))

    def attachment(index, name):
        raw = distinct_photo(index)
        key = sha256(raw).hexdigest()
        sealed(photos / (key + ".enc"), raw, f"attachment:{owner}:{key}")
        return {"id": key, "name": name, "mime": "image/png", "size": len(raw)}

    visible = attachment(17, "early-image.png")
    hidden = attachment(18, "hidden-context.png")
    stamp = "2026-03-04T11:23:00Z"
    record = {"id": chat(0), "updated": stamp, "created": stamp, "title": "Synthetic archive",
              "turns": [], "draft_attachments": [visible],
              "contexts": [[{"role": "user", "attachments": [hidden]}]]}
    sealed(data.path(0), json.dumps(record).encode(), f"conversation:{owner}:{chat(0)}")
    return visible, hidden


def connect(site, name):
    session = requests.Session()
    session.trust_env = False
    login = session.post(site + "/api/v2/login", timeout=10,
                         json={"username": name, "password": os.environ["LAB_LOGIN"]})
    assert login.status_code == 200
    session.headers.update(Authorization="Bearer " + login.json()["token"], Origin=site)
    return Journal(site, session, ())


def physical(root):
    return {f.name: sha256(f.read_bytes()).digest() for f in root.iterdir() if f.name.isdecimal()}


def reject(binary, env, action):
    op = subprocess.run([binary, "migrate", action], env=env, capture_output=True, timeout=30)
    assert op.returncode != 0, ("expected refusal", action)


def snapshot(sql):
    return sql("""SELECT jsonb_agg(jsonb_build_array(entry_id,photo_id,position,encode(sha256(content),'hex'))
                  ORDER BY entry_id,position) FROM astering_wellness_photos""")


def upgrade(previous, binary, web, root, env, sql):
    assert "18/18" in cli(previous, env, "migrate", "init")
    for user in ("mapper", "visitor"):
        cli(previous, env, "user", "create", "-u", user, "-e", user+"@example.test",
            "--password-stdin", data=os.environ["LAB_LOGIN"]+"\n")
    with backend(previous, env, web) as (site, _):
        owner = connect(site, "mapper")
        peer = connect(site, "visitor")
        bundle = [upload_photo(owner, n) for n in range(5)]
        meal = entry("lunch", DAY, "12:04", photo_ids=bundle)
        saved = owner.json(ENTRIES, meal, status=201)
        legacy = entry("snack", DAY, "12:05", photo=b64encode(distinct_photo(7)).decode())
        old = owner.json(ENTRIES, legacy, status=201)
        target = f"{ENTRIES}/{saved['id']}"
        for n in range(5):
            peer.json(ENTRIES, entry("dinner", DAY, f"20:0{n}", photo_ids=[upload_photo(peer,n)]), status=201)
        for n in range(22):
            owner.json(ENTRIES, entry("water", DAY, f"14:{n:02}", water_ml=100), status=201)
        ids = {who: int(sql(f"SELECT id FROM users WHERE username='{who}'")) for who in ("mapper", "visitor")}
        grant(owner, ids["visitor"], "visitor", False)
        actual = [owner.request(target+"/photo", params={"photo_id": p}).content for p in bundle]
        for who in (owner, peer):
            assert who.json(FILES)["total"] == 0
        assert len(json.loads(snapshot(sql))) == 11
        temp = upload_photo(peer, 15)
    print("REPRO 3.6.0: 11 photos in seven entries, neither owner's Drive has any photos")
    visible, hidden = early_images(root, ids["mapper"])
    before = snapshot(sql)
    # Force a collision on the second physical original. The first is rolled
    # back, a foreign path is untouched and the 3.6.0 gallery is still intact.
    collision = root / "2"
    assert not collision.exists() and not physical(root)
    collision.write_bytes(b"synthetic occupied path")
    reject(binary, env, "up")
    assert physical(root) == {"2": sha256(b"synthetic occupied path").digest()}
    assert before == snapshot(sql) and sql("SELECT count(*) FROM files") == "0"
    assert "18/18" in cli(previous, env, "migrate", "status")
    collision.unlink()
    print("PASS failed publish rolls back earlier files, schema and gallery")
    assert "19/19" in cli(binary, env, "migrate", "up")
    inventory = physical(root)
    assert len(inventory) == 11
    assert "19/19" in cli(binary, env, "migrate", "up")
    assert physical(root) == inventory
    assert before == sql("""SELECT jsonb_agg(jsonb_build_array(entry_id,photo_id,position,
              encode(content_sha256,'hex')) ORDER BY entry_id,position) FROM astering_wellness_photos""")
    assert sql("SELECT count(*) FROM drive_files WHERE origin_kind='wellness'") == "11"
    assert sql("SELECT count(*) FROM astering_wellness_uploads") == "1"
    assert json.loads(cli(binary, env, "migrate", "audit"))["findings"]["invalid_wellness_originals"] == 0
    reject(binary, env, "rollback-additions")
    assert "19/19" in cli(binary, env, "migrate", "status")
    print("PASS upgrade verified order, digests, restart, draft isolation and downgrade protection")

    with backend(binary, env, web) as (site, _):
        owner = connect(site, "mapper")
        peer = connect(site, "visitor")
        assert "legacy_chat_count" not in owner.json(FILES)
        assert owner.json(FILES+"?include_legacy=true")["legacy_chat_count"] == 2
        assert peer.json(FILES+"?include_legacy=true")["legacy_chat_count"] == 0
        archive = owner.request("/drive/legacy-chat")
        assert "no-store" in archive.headers["Cache-Control"]
        assert archive.json()["files"] == [visible | {"conversation_id":chat(0)}]
        assert archive.json()["unavailable"] == 1
        assert hidden["name"].encode() not in archive.content
        assert peer.json("/drive/legacy-chat")["files"] == []
        photo = "/ai/conversations/"+chat(0)+"/attachments/"
        assert owner.request(photo+visible["id"]).content == distinct_photo(17)
        owner.request(photo+hidden["id"], status=404)
        peer.request(photo+visible["id"], status=404)
        print("PASS early chat photo visible only to the uploader, no hidden context or plaintext copies")
        assert owner.json(ENTRIES, meal, status=201) == saved
        assert owner.json(ENTRIES, legacy, status=201) == old
        owner.request(ENTRIES, legacy | {"photo": b64encode(distinct_photo(9)).decode()}, status=409)
        assert physical(root) == inventory
        assert owner.json(FILES+"?origin=wellness&file_type=image")["total"] == 6
        assert owner.json(FILES+"?origin=wellness&images=true")["total"] == 6
        assert peer.json(FILES+"?origin=wellness")["total"] == 5
        assert peer.json(FILES+"?origin=wellness&orphan=true")["total"] == 0
        assert owner.json(FILES+"?origin=wellness&temporary=true")["total"] == 0
        owner.request(FILES+"?origin=bogus", status=422)
        query = {"scope":"mine", "entry_id":saved["id"], "day":DAY}
        assert saved["id"] not in [row["id"] for row in owner.listed("mine", DAY)]
        row, = owner.json(ENTRIES, params=query)["items"]
        assert row["photo_ids"] == bundle
        assert peer.json(ENTRIES, params=query)["items"] == []
        assert owner.json(ENTRIES, params=query | {"day":"2024-06-08"})["items"] == []
        peer.request(ENTRIES, params=query | {"scope":"shared", "owner_id":ids["mapper"]}, status=422)
        assert all("photo_file_ids" not in r for r in peer.listed("shared",DAY,ids["mapper"]))
        assert len(row["photo_file_ids"]) == len(actual)
        for original, data in zip(row["photo_file_ids"], actual):
            link = f"{FILES}/{original}"
            assert owner.request(link+"/download").content == data
            assert inventory[str(original)] == sha256(data).digest()
            assert owner.json(link+"/usages")[0]["url"] == "/wellness?day="+DAY+"&entry="+str(saved["id"])
            peer.request(link+"/download", status=404)
            peer.request(link+"/usages", status=404)
            owner.request(link, {"action":"trash","revision":1}, method="PATCH", status=409)
        view = peer.request(target+"/photo")
        assert view.content == actual[0]
        validator = {"If-None-Match":view.headers["ETag"]}
        peer.request(target+"/photo", headers=validator, status=304)
        owner.request("/wellness/shares/"+str(ids["visitor"]),method="DELETE",status=204)
        peer.request(target+"/photo", headers=validator, status=404)
        print("PASS target beyond page one, same bytes, usage, owner-only IDs, share and revoke")
        extra = upload_photo(owner, 11)
        new = entry("dinner",DAY,"18:30",photo_ids=[extra,temp])
        owner.request(ENTRIES, new, status=404)
        assert physical(root) == inventory
        new["photo_ids"] = [extra]
        with ThreadPoolExecutor(2) as pool:
            receipts = list(pool.map(lambda _: connect(site,"mapper").json(ENTRIES, new, status=201), range(2)))
        assert receipts[0]==receipts[1]
        assert len(physical(root)) == 12
        assert owner.json(FILES+"?origin=wellness")["total"]==7
        print("PASS rejected mixed-owner save leaves no files, two concurrent submits produce one saved file")
        revision = {"revision":1,"kind":"lunch","local_time":meal["local_time"]}
        owner.request(target, revision | {"photo_ids":bundle[::-1]}, method="PUT")
        reverse, = owner.json(ENTRIES,params=query)["items"]
        assert reverse["photo_file_ids"] == row["photo_file_ids"][::-1]
        assert len(physical(root)) == 12
        owner.request(target, {"revision":2,"kind":"lunch","local_time":meal["local_time"],
                               "description":"Only the text left","clear_photo":True}, method="PUT")
        assert owner.json(FILES+"?origin=wellness&orphan=true")["total"]==5
        assert all("origin_url" not in f for f in owner.json(FILES+"?origin=wellness&orphan=true")["files"])
        assert len(physical(root)) == 12
        print("PASS reordering does not duplicate, clearing makes precisely five unreferenced originals")


def main():
    verify_lab()
    previous = ROOT / "server/target/prior/astering"
    binary = candidate_binary()
    assert previous.is_file() and previous.resolve() != binary.resolve()
    with database("18") as (ip, sql), TemporaryDirectory() as work:
        root = Path(work) / "files"
        root.mkdir()
        web = Path(work) / "web"
        web.mkdir()
        (web / "index.html").write_text("<!doctype html><title>Local test</title>")
        env = config(ip, root)
        upgrade(previous, binary, web, root, env, sql)


if __name__ == "__main__":
    main()
