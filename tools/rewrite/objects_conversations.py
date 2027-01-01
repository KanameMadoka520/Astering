"""Rehearse conversation and task attachments across .81 and Rust on lab S3."""
from io import BytesIO
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from objects_http import BUCKET, ephemeral
from archive_http import cli
from restore import database, drive, dump, new, old, restore, session, verify_lab
from repair_http import sql


CHATS = "/ai/conversations"
DRIVE = "/drive/files"


def create(owner, title):
    response = owner(CHATS, body={"title": title}, code=None)
    assert response.status_code in (200, 201), response.status_code
    return f"{CHATS}/{response.json()['id']}"


def upload(owner, chat, name, payload, mime):
    response = owner(f"{chat}/attachments", files={"file": (name, payload, mime)}, code=None)
    assert response.status_code in (200, 201), response.status_code
    return response.json()


def attach(owner, chat, file_id, code=None):
    response = owner(f"{chat}/attachments/from-drive", body={"file_id": file_id}, code=code)
    if code is None:
        assert response.status_code in (200, 201), response.status_code
    return response.json()


def archived(owner, chat, file, payload):
    response = owner(f"{chat}/export?format=zip")
    with ZipFile(BytesIO(response.content)) as archive:
        attachments = [key for key in archive.namelist() if key.startswith("attachments/") and not key.endswith("/")]
        assert len(attachments) == 1, attachments
        assert attachments[0].endswith("/" + file["name"])
        assert archive.read(attachments[0]) == payload


def item(owner, file_id):
    [original] = owner(f"{DRIVE}?file_id={file_id}").json()["files"]
    assert original["file_id"] == file_id
    return original


def isolated(files, mc, originals):
    prefix = f"lab/{BUCKET}/files/"
    for file_id, payload in originals.items():
        assert mc("cat", prefix + str(file_id)).stdout == payload
    listing = mc("ls", prefix).stdout.splitlines()
    assert {row.split()[-1].decode() for row in listing} == {str(number) for number in originals}, listing
    assert not any(path.name.isdecimal() for path in files.iterdir())


def exercise(db, files, options, mc):
    image = drive["png"]()
    note = b"Task attachment prepared in the conversation.\n"
    with old(db, files, objects=options) as base:
        owner = session(base, "mapper")
        previous = create(owner, "Old object attachment")
        first = upload(owner, previous, "legacy.png", image, "image/png")
        old_file = first["drive_file_id"]
        old_download = f"{previous}/attachments/{first['id']}"
        assert owner(old_download).content == image
        assert owner(f"{DRIVE}/{old_file}/download").content == image
    isolated(files, mc, {old_file: image})
    print("PASS .81 conversation and Drive share one object with no local numeric original")

    cli(db, files, "migrate", "up")
    with new(db, files, objects=options) as base:
        owner = session(base, "mapper")
        reader = session(base, "reader")
        visitor = session(base, "visitor")
        assert owner(old_download).content == image
        assert owner(f"{DRIVE}/{old_file}/download").content == image
        assert not owner(previous).json()["draft_attachments"][0].get("missing", False)
        picked = create(owner, "Choose the same object from Drive")
        reused = attach(owner, picked, old_file)
        assert reused["drive_file_id"] == old_file and reused["id"] == first["id"]
        assert owner(f"{picked}/attachments/{reused['id']}").content == image
        archived(owner, picked, reused, image)

        chat = create(owner, "Turn a conversation upload into a task attachment")
        fresh = upload(owner, chat, "handover.txt", note, "text/plain")
        new_file = fresh["drive_file_id"]
        assert new_file != old_file
        chat_download = f"{chat}/attachments/{fresh['id']}"
        assert owner(chat_download).content == note
        assert owner(f"{DRIVE}/{new_file}/download").content == note
        archived(owner, chat, fresh, note)
        own_chat = create(reader, "Reader cannot select another account's objects")
        attach(reader, own_chat, new_file, code=404)
        assert reader(chat_download, code=None).status_code in (403, 404)

        project = owner("/projects", body={"title": "Shared object attachment"}, code=201).json()["id"]
        owner(f"/projects/{project}/users", body={"username": "reader", "permission": 0}, code=201)
        task = owner(f"/projects/{project}/tasks", body={"title": "Keep the conversation original"}, code=201).json()["id"]
        revision = item(owner, new_file)["revision"]
        attached = owner(f"{DRIVE}/{new_file}/attach", body={"task_id": task, "revision": revision}).json()
        assert attached["file"]["id"] == new_file
        task_download = f"/tasks/{task}/attachments/{attached['id']}"
        assert reader(task_download).content == note
        assert visitor(task_download, code=None).status_code in (403, 404)
        reader(f"{DRIVE}/{new_file}/download", code=404)
        assert {usage["kind"] for usage in owner(f"{DRIVE}/{new_file}/usages").json()} == {"attachment", "chat_draft"}

        owner(chat, method="DELETE", code=204)
        owner(chat_download, code=404)
        assert reader(task_download).content == note
        assert owner(f"{DRIVE}/{new_file}/download").content == note
        assert [usage["kind"] for usage in owner(f"{DRIVE}/{new_file}/usages").json()] == ["attachment"]
        revision = item(owner, new_file)["revision"]
        original = f"{DRIVE}/{new_file}"
        blocked = owner(original, body={"action": "trash", "confirm": True, "revision": revision},
                        method="PATCH", code=409).json()
        assert blocked["detail"] == "drive_in_use"
        assert item(owner, new_file)["revision"] == revision
        assert reader(task_download).content == note
        # A pre-upgrade tombstone still serves its authorized task replica.
        sql(db, f"UPDATE drive_files SET trashed_at=now(), revision=revision+1 WHERE file_id={new_file}")
        assert reader(task_download).content == note
        purge = owner(original, body={"action": "purge", "confirm": True,
                      "confirm_name": fresh["name"], "revision": revision + 1}, method="PATCH", code=409)
        assert purge.json()["detail"] == "drive_in_use"
        owner(original, body={"action": "restore", "revision": revision + 1}, method="PATCH")
    isolated(files, mc, {old_file: image, new_file: note})
    print("PASS Rust reads .81, selects the existing object, exports exact bytes and retains a shared task through chat deletion and legacy trash")

    with old(db, files, objects=options) as base:
        owner = session(base, "mapper")
        reader = session(base, "reader")
        visitor = session(base, "visitor")
        assert owner(old_download).content == image
        assert owner(f"{picked}/attachments/{reused['id']}").content == image
        assert owner(task_download).content == reader(task_download).content == note
        assert owner(f"{DRIVE}/{new_file}/download").content == note
        owner(chat_download, code=404)
        reader(f"{DRIVE}/{new_file}/download", code=404)
        assert visitor(task_download, code=None).status_code in (403, 404)
    isolated(files, mc, {old_file: image, new_file: note})
    print("PASS .81 rollback reads Rust task attachment and surviving chats while preserving account separation and object keys")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory(prefix="astering-object-chats-") as temporary, ephemeral() as (options, mc):
        root = Path(temporary)
        files = root / "files"
        files.mkdir()
        snapshot = root / "baseline.pgdump"
        restore(db, snapshot, dump("reference", snapshot))
        exercise(db, files, options, mc)
