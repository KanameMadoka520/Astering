"""Rehearse Drive's legacy conversation references after a mismatched restore."""

from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from objects_conversations import DRIVE, create, item, upload
from repair_http import sql
from archive_http import cli
from restore import database, dump, new, old, restore, session, verify_lab


UNKNOWN = [{"kind": "chat", "title": "", "url": "", "restricted": True}]
RECOVERED = "Restored without an index entry"
PAYLOAD = b"The restored chat still references this original.\n"


def identifier(chat):
    return str(UUID(chat.rsplit("/", 1)[1]))


def trash(owner, file_id, code=200):
    return owner(f"{DRIVE}/{file_id}", method="PATCH", code=code, body={
        "action": "trash", "confirm": True, "revision": item(owner, file_id)["revision"],
    }).json()


def purge(owner, file_id, name, revision, code=200):
    return owner(f"{DRIVE}/{file_id}", method="PATCH", code=code, body={
        "action": "purge", "confirm": True, "confirm_name": name, "revision": revision,
    }).json()


def exercise(db, files):
    uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))

    def pins(file_id):
        return int(sql(db, f"SELECT count(*) FROM drive_chat_refs WHERE owner_id={uid} AND file_id={file_id}"))

    with old(db, files) as base:
        owner = session(base, "mapper")
        recovered = create(owner, RECOVERED)
        legacy = upload(owner, recovered, "restored.txt", PAYLOAD, "text/plain")
        live_id = legacy["drive_file_id"]
        removed = create(owner, "The old server removed this chat")
        stale_id = upload(owner, removed, "removed.txt", b"Unreferenced original.\n", "text/plain")["drive_file_id"]
        uncertain = create(owner, "Private unreadable record")
        uncertain_id = upload(owner, uncertain, "uncertain.txt", b"Uncertain original.\n", "text/plain")["drive_file_id"]
        assert pins(live_id) == pins(stale_id) == pins(uncertain_id) == 1
        owner(removed, method="DELETE", code=204)
        assert pins(stale_id) == 0

    # Emulate restoring private files and their SQL index from different times.
    sql(db, f"DELETE FROM drive_chat_refs WHERE file_id={live_id}")
    sql(db, f"INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created) "
            f"VALUES({uid},'{identifier(removed)}',{stale_id},now())")
    folder = files / ".tcymc-ai" / "conversations" / str(uid)
    ciphertext = folder / (identifier(uncertain) + ".enc")
    assert pins(live_id) == 0 and pins(stale_id) == pins(uncertain_id) == 1

    live_route, stale_route, uncertain_route = (f"{DRIVE}/{v}" for v in (live_id, stale_id, uncertain_id))
    download = f"{recovered}/attachments/{legacy['id']}"
    cli(db, files, "migrate", "up")
    with new(db, files) as base:
        owner = session(base, "mapper")
        assert owner(download).content == PAYLOAD
        assert owner(live_route + "/usages").json() == []

        # A writer creates its temporary file before committing the Drive pin.
        staged = folder / ".conversation-pin-regression"
        staged.write_bytes(b"Synthetic unpublished conversation")
        assert owner(stale_route + "/usages").json() == UNKNOWN
        assert pins(stale_id) == 1
        staged.unlink()

        moved = folder.with_name(f"{uid}-pin-regression")
        folder.rename(moved)
        try:
            assert owner(stale_route + "/usages").json() == UNKNOWN
            assert pins(stale_id) == 1
        finally:
            moved.rename(folder)

        # Two requests can try to release the same proven-stale reference.
        other = session(base, "mapper")
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [pool.submit(call, stale_route + "/usages") for call in (owner, other)]
            assert all(result.result(timeout=15).json() == [] for result in results)
        assert pins(stale_id) == 0
        print("PASS unreadable directory and an unpublished write retain the pin, and concurrent reads can release it")

        assert trash(owner, live_id, code=409)["detail"] == "drive_in_use"
        assert pins(live_id) == 1
        expected = [{"kind": "chat_draft", "title": RECOVERED,
                     "url": f"/ai?chat={identifier(recovered)}", "restricted": False}]
        assert owner(live_route + "/usages").json() == expected
        session(base, "reader")(live_route + "/usages", code=404)

        # No new tombstone is allowed while the owner's archive is uncertain.
        # Mark the proven-unused file before introducing the damaged record.
        trashed_revision = trash(owner, stale_id)["revision"]
        saved = ciphertext.read_bytes()
        ciphertext.write_bytes(b"Unreadable synthetic conversation")
        try:
            assert owner(live_route + "/usages").json() == expected
            assert owner(uncertain_route + "/usages").json() == UNKNOWN
            assert pins(uncertain_id) == 1
            assert trash(owner, uncertain_id, code=409)["detail"] == "drive_chat_unreadable"
            assert purge(owner, stale_id, "removed.txt", trashed_revision, code=409)["detail"] == "drive_chat_unreadable"
            assert (files / str(stale_id)).is_file()
        finally:
            ciphertext.write_bytes(saved)
        print("PASS trash repairs a live pin, scoped usage survives unrelated damaged data, and trash and purge fail closed")

        purge(owner, stale_id, "removed.txt", trashed_revision)
        assert not (files / str(stale_id)).exists()
        assert (files / str(live_id)).read_bytes() == PAYLOAD
        assert (files / str(uncertain_id)).is_file()

    with old(db, files) as base:
        owner = session(base, "mapper")
        assert owner(download).content == PAYLOAD
        [usage] = owner(live_route + "/usages").json()
        assert usage["kind"] == "chat_draft" and usage["title"] == RECOVERED
        assert pins(live_id) == pins(uncertain_id) == 1 and pins(stale_id) == 0
    print("PASS an unreferenced original can be purged after recovery, and .81 reads the retained bytes and reconciled pins")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory(prefix="astering-chat-pins-") as temporary:
        root = Path(temporary)
        files = root / "files"
        files.mkdir()
        snapshot = root / "baseline.pgdump"
        restore(db, snapshot, dump("reference", snapshot))
        exercise(db, files)
