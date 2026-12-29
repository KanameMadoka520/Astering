"""Restore an encrypted .81 conversation and its S3 original from a Rust dump."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from objects_conversations import DRIVE, archived, create, upload
from objects_http import BUCKET, admin, ephemeral
from restore import database, dump, new, old, out, psql, restore, session, verify_lab


TITLE = "Synthetic archive conversation · 海岸记录"
NAME = "offline-draft.txt"
PAYLOAD = b"Original from the archived conversation.\n"


def read_conversation(base, chat, draft):
    owner = session(base, "mapper")
    record = owner(chat).json()
    assert record["title"] == TITLE
    [stored] = record["draft_attachments"]
    for field in ("id", "drive_file_id", "name", "size"):
        assert stored[field] == draft[field], field
    assert not stored.get("missing", False)
    download = f"{chat}/attachments/{draft['id']}"
    assert owner(download).content == PAYLOAD
    assert owner(f"{DRIVE}/{draft['drive_file_id']}/download").content == PAYLOAD
    archived(owner, chat, draft, PAYLOAD)
    other = session(base, "reader")
    other(chat, code=404)
    assert other(download, code=None).status_code in (403, 404)


def assert_original(files, bucket, mc, file_id):
    assert mc("cat", f"lab/{bucket}/files/{file_id}").stdout == PAYLOAD
    assert not any(path.name.isdecimal() for path in files.iterdir())


def exercise(root, source, options, mc):
    files = root / "files"
    files.mkdir()
    snapshot = root / "baseline.pgdump"
    restore(source, snapshot, dump("reference", snapshot))
    with old(source, files, objects=options) as base:
        owner = session(base, "mapper")
        chat = create(owner, TITLE)
        draft = upload(owner, chat, NAME, PAYLOAD, "text/plain")
        assert draft["size"] == len(PAYLOAD)
        read_conversation(base, chat, draft)

    chat_id = chat.rsplit("/", 1)[1]
    [record] = (files / ".tcymc-ai" / "conversations").glob(f"*/{chat_id}.enc")
    member = record.relative_to(root)
    ciphertext = record.read_bytes()
    assert ciphertext and TITLE.encode() not in ciphertext and NAME.encode() not in ciphertext
    file_id = draft["drive_file_id"]
    assert_original(files, BUCKET, mc, file_id)
    print("PASS .81 created readable draft metadata in an encrypted conversation and an S3-only original", flush=True)

    admin(root, source, options, "dump", "--path", str(root), "-f", "chat-archive")
    archive_path = root / "chat-archive.zip"
    with ZipFile(archive_path) as archive:
        assert archive.read(member.as_posix()) == ciphertext
        assert archive.read(f"files/{file_id}") == PAYLOAD
    print("PASS native archive contains the exact encrypted record and S3 original bytes", flush=True)

    with database("b") as target:
        destination = root / "restored"
        destination.mkdir()
        restored_files = destination / "files"
        bucket = BUCKET + "-chat-restored"
        mc("mb", f"lab/{bucket}")
        staged = {**options, "ASTERING_FILES_S3_BUCKET": bucket}
        empty_database = "SELECT to_regclass('public.files') IS NULL"
        assert out(*psql, target, "-c", empty_database) == "t"
        assert not mc("ls", f"lab/{bucket}").stdout
        command = ("restore", str(archive_path), "--preserve-config")
        admin(destination, target, staged, *command, "--dry-run")
        assert out(*psql, target, "-c", empty_database) == "t"
        assert not restored_files.exists() and not mc("ls", f"lab/{bucket}").stdout

        admin(destination, target, staged, *command)
        assert (destination / member).read_bytes() == ciphertext
        assert_original(restored_files, bucket, mc, file_id)
        print("PASS dry run leaves an empty target intact and restore recreates the private file and separate bucket", flush=True)

        with new(target, restored_files, objects=staged) as base:
            read_conversation(base, chat, draft)
        with old(target, restored_files, objects=staged) as base:
            read_conversation(base, chat, draft)
        assert_original(restored_files, bucket, mc, file_id)
        print("PASS Rust and .81 reopen the restored conversation, download and export the original, and preserve ownership", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with (database("a") as source, TemporaryDirectory(prefix="astering-chat-archive-") as temporary,
          ephemeral() as (options, mc)):
        exercise(Path(temporary), source, options, mc)
