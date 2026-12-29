"""Restored legacy records must keep their last original through purge retries."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from restore import database, drive, dump, new, restore, verify_lab
from storage_conversations import Corpus
from storage_objects import apply, preview, selected
from storage_scale import register


def check(db, files):
    name = "offline.png"
    record = drive["png"]()
    with new(db, files, enable_registration=True) as host:
        uid, sid = register(host)
        owner = drive["client"](host, sid)
        chats = Corpus(files, uid)
        for direct in (False, True):
            fid = owner("/drive/files", files={"file": (name, record, "image/png")}).json()["file_id"]
            path = files / str(fid)
            assert apply(owner, preview(owner, selected(fid))["token"])["status"] == "completed"
            approval = preview(owner, selected(fid, 2, "purge"))
            assert approval["allowed"]
            path.write_bytes(b"partial")
            result = apply(owner, approval["token"])
            assert result["status"] == "failed" and result["reason"] == "purge_retry"
            path.write_bytes(record)
            body = {"action": "purge", "revision": 3, "confirm": True, "confirm_name": name}

            def attempt(*, reviewed=True):
                if direct:
                    confirmed = body.copy()
                    if reviewed:
                        [row] = owner(f"/drive/files?file_id={fid}&trash=true").json()["files"]
                        assert row["purging"]
                        confirmed["revision"] = row["revision"]
                    response = owner(f"/drive/files/{fid}", method="PATCH", code=0, body=confirmed)
                    return response.json().get("detail")
                return apply(owner, approval["token"])["reason"]

            # Recover a valid, pre-pin record between failure and confirmation.
            chats.record(1, hidden=fid)
            denied = attempt()
            assert path.exists() and path.read_bytes() == record, "purge retry removed a referenced original"
            assert denied == ("drive_in_use" if direct else "in_use")
            if direct:
                # The recovered pin changes the revision, so resubmit with a fresh review.
                assert attempt(reviewed=False) == "drive_changed"
            chats.path(1).write_bytes(b"unreadable")
            assert attempt() == ("drive_chat_unreadable" if direct else "references_unavailable")
            assert path.read_bytes() == record
            chats.record(1)
            assert attempt() in (None, "")
            assert not path.exists()
            print("PASS", "Drive" if direct else "Storage", "purge retry rechecks restored chat, unreadable blocked")


def main():
    verify_lab()
    os.umask(0o077)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        check(db, files)


if __name__ == "__main__":
    main()
