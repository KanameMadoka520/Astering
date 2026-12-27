"""Last-copy protection for local and object-store cleanup, only in disposable labs."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from objects_http import BUCKET, ephemeral
from restore import database, drive, dump, new, restore, verify_lab
from storage_objects import apply, preview, put, selected
from storage_scale import FILES, register


def check(db, files, options=None, mc=None):
    kind = "local" if mc is None else "object"
    remote = f"lab/{BUCKET}/files/"
    original = drive["png"]()
    derivative = b"last preview"

    def write(path, data):
        if mc is None:
            (files / path).write_bytes(data)
        else:
            put(mc, remote + path, data)

    def remove(path):
        if mc is None:
            (files / path).unlink()
        else:
            mc("rm", remote + path)

    def read(path):
        if mc is None:
            return (files / path).read_bytes()
        return mc("cat", remote + path).stdout

    with new(db, files, objects=options, enable_registration=True) as host:
        _, sid = register(host)
        owner = drive["client"](host, sid)

        def upload():
            return owner("/drive/files", files={"file":("proof.png", original, "image/png")}).json()["file_id"]

        def blocked(choice):
            rejected = preview(owner, choice)
            assert not rejected["allowed"] and not rejected["token"]
            assert rejected["reason"] == "original_unverified"

        def refused(ticket, why):
            result = apply(owner, ticket)
            assert result["status"] == "failed" and result["reason"] == why
            assert not result["bytes_complete"] and result["freed_bytes"] == 0

        fid = upload()
        key, thumb = str(fid), f"previews/{fid}_sm"
        write(thumb, derivative)
        choice = selected(fid, 1, "clear_previews")
        cleanup = preview(owner, choice)["token"]
        assert cleanup
        remove(key)
        row = owner(FILES + "?category=previews").json()["items"][0]
        assert row["file_id"] == fid and not row["storage_complete"]
        assert row["preview_bytes"] == len(derivative)
        blocked(choice)
        refused(cleanup, "preview_cleanup_retry")
        assert read(thumb) == derivative
        write(key, b"wrong size")
        blocked(choice)
        refused(cleanup, "preview_cleanup_retry")
        assert read(thumb) == derivative
        remove(key)
        if mc is None:
            target = files / "external"
            target.write_bytes(original)
            for link in ("symlink_to", "hardlink_to"):
                getattr(files / key, link)(target)
                blocked(choice)
                refused(cleanup, "preview_cleanup_retry")
                assert read(thumb) == derivative and target.read_bytes() == original
                remove(key)
            print("PASS local soft and hard links never authorize thumbnail cleanup")
        write(key, original)
        result = apply(owner, cleanup)
        assert result["status"] == "completed" and result["freed_bytes"] == len(derivative)
        assert read(key) == original
        print("PASS", kind, "verified thumbnail accounting, changed and absent original guarded")

        write(thumb, derivative)
        assert apply(owner, preview(owner, selected(fid))["token"])["status"] == "completed"
        ticket = preview(owner, selected(fid, 2, "purge"))["token"]
        assert ticket
        remove(key)
        refused(ticket, "purge_retry")
        blocked(selected(fid, 3, "purge"))
        refused(ticket, "purge_retry")
        assert read(thumb) == derivative
        write(key, original)
        result = apply(owner, ticket)
        assert result["bytes_complete"] and result["freed_bytes"] == len(derivative) + len(original)
        assert apply(owner, ticket)["status"] == "already_done"
        assert not owner(FILES + "?scope=trash").json()["items"]
        print("PASS", kind, "tombstone plus an existing thumbnail remains recoverable until repair")

        orphan = upload()
        assert apply(owner, preview(owner, selected(orphan))["token"])["status"] == "completed"
        receipt = preview(owner, selected(orphan, 2, "purge"))["token"]
        remove(str(orphan))
        refused(receipt, "purge_retry")
        # A previous removal can have succeeded before metadata was retired.
        accepted = preview(owner, selected(orphan, 3, "purge"))
        assert accepted["allowed"] and accepted["expected_freed_bytes"] == 0
        result = apply(owner, accepted["token"])
        assert result["status"] == "completed" and not result["bytes_complete"]
        assert result["freed_bytes"] == 0 and not owner(FILES + "?scope=trash").json()["items"]
        print("PASS", kind, "already empty after committed tombstone, no invented reclaimed bytes")


def main():
    verify_lab()
    os.umask(0o077)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        files = root / "files"
        files.mkdir()
        (files / "previews").mkdir()
        check(db, files)
        with ephemeral() as (options, mc):
            check(db, files, options, mc)


if __name__ == "__main__":
    main()
