"""Private storage routes require an active human SID, even for an administrator."""
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import requests

from mcp_catalog import mcp
from roundtrip import clients
from restore import ROOT, database, drive, dump, new, restore, verify_lab
from storage_scale import register, FILES

APP = ROOT / "server/crates/app/src"
storage = runpy.run_path(str(APP / "drive/personal_storage/interop.py"))
selected, preview, apply = (storage[key] for key in ("selected", "preview", "apply"))
issue = runpy.run_path(str(APP / "tokens/interop.py"))["issue"]
exchange = runpy.run_path(str(APP / "shares/interop.py"))["exchange"]
client = drive["client"]
CHATS = "/user/storage/conversations"
SUMMARY = "/user/storage"


def denied(actor, item, token):
    for path in (SUMMARY, FILES, CHATS):
        actor(path, code=401)
    actor(storage["review"], body={"items": [item]}, code=401)
    actor(storage["execute"], body={"confirm":True, "tokens":[token]}, code=401)


def check_mcp(host, token):
    with requests.Session() as session:
        session.trust_env = False
        session.headers.update(Authorization="Bearer " + token)
        names = {t["name"] for t in mcp(session, host, "tools/list", {})["tools"]}
        assert "find_action" in names and "do_action" in names

        def call(name, args):
            return mcp(session, host, "tools/call", {"name": name, "arguments": args})

        actions = {a["name"] for a in call("find_action", {})["structuredContent"]["actions"]}
        assert actions and not any("user_storage" in action for action in names | actions)
        for action in ("user_storage", "user_storage_files", "user_storage_conversations",
                       "user_storage_cleanup_preview", "user_storage_cleanup_execute"):
            result = call("do_action", {"action":action,"arguments":{}})
            assert result.get("isError") and not result.get("structuredContent")


def check(db, files):
    with new(db, files, enable_registration=True) as host:
        _, sid = register(host)
        req, other = clients(host, ("mapper",))
        aid = req("/user")["id"]
        other = other.headers["Authorization"].removeprefix("Bearer ")
    with new(db, files, operator=aid) as host:
        owner, admin = client(host, sid), client(host, other)
        admin("/system/accounts")
        data = drive["png"]()
        file_id = owner("/drive/files", files={"file":("photo-storage-access.png", data, "image/png")}).json()["file_id"]
        owner("/ai/conversations", body={"title":"Testing private accounting"}, code=201)
        assert owner(CHATS).json()["total"] == 1
        item = selected(file_id)
        ticket = preview(owner, item)["token"]
        assert ticket
        assert not admin(CHATS + "?q=Testing%20private%20accounting").json()["items"]
        assert not admin(FILES+"?q=photo-storage-access.png").json()["items"]
        admin(SUMMARY)
        assert preview(admin, item)["reason"] == "missing_or_forbidden"
        assert apply(admin, ticket)["reason"] == "preview_expired"
        print("PASS live administrator has independent private files, conversations and confirmations")
        project = owner("/projects", body={"title":"Shared project"}, code=201).json()["id"]
        path = f"/projects/{project}"
        share = owner(path+"/shares", body={"permission":2}, code=201).json()
        guest = client(host, exchange(host, share))
        assert guest(path).json()["max_permission"] == 2
        denied(guest, item, ticket)
        print("PASS shared project administrator denied all five personal storage routes")
        grants = {"drive": list(owner("/routes").json()["drive"]), "mcp":["access"],
                  "projects":["read_one"], "filters":["create"], "other":["user"]}
        token = issue(owner, grants)["token"]
        key = client(host, token)
        assert key("/drive/files").json()["files"][0]["file_id"] == file_id
        denied(key, item, ticket)
        check_mcp(host, token)
        print("PASS actual Drive + user + MCP token has no personal storage capability")

        guarded = owner("/drive/files", files={"file":("check.txt", b"before")}).json()["file_id"]
        recycle = preview(owner, selected(guarded))
        assert apply(owner,recycle["token"])["status"] == "completed"
        confirm = preview(owner,selected(guarded,2,"purge"))
        target = files / str(guarded)
        target.write_bytes(b"longer replacement")
        rejected = apply(owner,confirm["token"])
        assert rejected["reason"] == "purge_retry" and not rejected["bytes_complete"]
        assert target.read_bytes() == b"longer replacement"
        target.write_bytes(b"before")
        assert apply(owner,confirm["token"])["freed_bytes"] == 6 and not target.exists()
        print("PASS ordinary file mismatch preserved on disk, retry after restoring original")
        owner("/logout", method="POST")
        denied(owner, item, ticket)
        assert (files / str(file_id)).read_bytes() == data
        assert key("/drive/files").json()["total"] == 1
        print("PASS the issuing SID was revoked, no confirmation or original consumed")


def main():
    verify_lab()
    os.umask(0o077)
    with database("b") as db, TemporaryDirectory() as work:
        base = Path(work)
        files = base / "files"
        files.mkdir()
        pg = base / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        check(db, files)


if __name__ == "__main__":
    main()
