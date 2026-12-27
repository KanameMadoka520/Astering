"""Verify .81 preview accounting and selective cleanup on a private MinIO."""
from concurrent.futures import ThreadPoolExecutor
import os
from io import BytesIO
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from objects_http import BUCKET, ephemeral
from restore import ROOT, database, drive, dump, new, old, restore, verify_lab
from storage_scale import register, FILES

storage = runpy.run_path(str(ROOT / "server/crates/app/src/drive/personal_storage/interop.py"))
selected, preview, apply = (storage[key] for key in ("selected", "preview", "apply"))


def put(mc, target, data):
    # Avoid the multipart stdin uploader reserving large buffers in the lab.
    mc("pipe", "/tmp/input", body=data)
    mc("cp", "--quiet", "--disable-multipart", "/tmp/input", target)


def next_page(mc, prefix):
    # Lexicographically precede every canonical key. Even with 1,000 results
    # per page, the reader must request the continuation to see real previews.
    archive = BytesIO()
    with ZipFile(archive, "w") as records:
        for index in range(1001):
            records.writestr(f"folder/001_{index}", b"small file")
    stage = f"lab/{BUCKET}/source.zip"
    put(mc, stage, archive.getvalue())
    mc("cp", "--quiet", "--max-workers", "4", "--zip", "--recursive", stage + "/folder/", "/tmp/many/")
    mc("cp", "--quiet", "--max-workers", "4", "--recursive", "/tmp/many/", prefix)
    assert len(mc("ls", prefix).stdout.splitlines()) == 1001


def check(db, files, options, mc):
    root = f"lab/{BUCKET}/files/"
    prefix = root + "previews/"
    data = drive["png"]()

    def upload(client, name):
        return client("/drive/files", files={"file": (name, data, "image/png")}).json()["file_id"]

    with new(db, files, objects=options, enable_registration=True) as host:
        _, sid = register(host)
        _, second = register(host)
        owner = drive["client"](host, sid)
        photo = upload(owner, "picture.png")
        chapter = upload(owner, "chapter.png")
        other = upload(drive["client"](host, second), "neighbor.png")
    next_page(mc, prefix)
    protected = [f"0{photo}_md", f"{photo}_md.bak", f"{chapter}_unknown", f"{other}_xl"]
    for key in [f"{photo}_sm", f"{photo}_lg", f"{chapter}_xl", f"{chapter}_md",
                f"{chapter}_sm", *protected]:
        put(mc, prefix + key, data)

    for role, run in (("legacy", old), ("rust", new)):
        with run(db, files, objects=options) as host:
            owner = drive["client"](host, sid)
            stats = owner("/user/storage").json()
            assert stats["complete"] and stats["file_count"] == 2
            assert stats["original_file_bytes"] == 2 * len(data)
            assert stats["preview_bytes"] == 5 * len(data)
            page = owner(FILES + "?category=previews&sort_by=preview_bytes").json()
            assert page["complete"] and page["total"] == 2
            assert [(r["file_id"], r["preview_bytes"]) for r in page["items"]] == [
                (chapter, 3 * len(data)), (photo, 2 * len(data))]
            assert all(r["storage_complete"] for r in page["items"])
            print("PASS", role, "S3 aggregate on page 2, canonical sizes, global order and account filter")

    with new(db, files, objects=options) as host:
        owner = drive["client"](host, sid)
        neighbor = drive["client"](host, second)
        clear = selected(photo, 1, "clear_previews")
        assert preview(neighbor, clear)["reason"] == "missing_or_forbidden"
        ticket = preview(owner, clear)
        assert ticket["expected_freed_bytes"] == 2 * len(data)
        assert apply(neighbor, ticket["token"])["reason"] == "preview_expired"
        result = apply(owner, ticket["token"])
        assert result["freed_bytes"] == 2 * len(data) and result["status"] == "completed"
        assert apply(owner, ticket["token"])["status"] == "already_done"
        assert mc("cat", root + str(photo)).stdout == data
        assert owner("/user/storage").json()["preview_bytes"] == 3 * len(data)
        assert owner(FILES + "?category=previews").json()["total"] == 1
        print("PASS preview-only receipt bound to one account and login, original preserved")
        trash = preview(owner, selected(chapter))
        assert apply(owner, trash["token"])["freed_bytes"] == 0
        assert mc("cat", prefix + f"{chapter}_md").stdout == data
        assert owner("/user/storage").json()["trash_count"] == 1
        ticket = preview(owner, selected(chapter, 2, "purge"))
        assert ticket["expected_freed_bytes"] == 4 * len(data)
        with ThreadPoolExecutor(max_workers=3) as pool:
            result = list(pool.map(lambda _: apply(owner, ticket["token"]), range(3)))
        assert sorted(r["status"] for r in result) == ["already_done", "already_done", "completed"]
        assert sum(r["freed_bytes"] for r in result) == 4 * len(data)
        assert owner("/user/storage").json()["preview_bytes"] == 0
        assert neighbor("/user/storage").json()["preview_bytes"] == len(data)
        for key in [root + str(chapter), *[prefix + f"{chapter}_{s}" for s in ("md", "sm", "xl")],
                    prefix + f"{photo}_lg", prefix + f"{photo}_sm"]:
            assert mc("stat", key, fail=True).returncode
        assert mc("cat", prefix + "001_1000").stdout == b"small file"
        for key in protected:
            assert mc("cat", prefix + key).stdout == data
        print("PASS trash retains all objects, permanent purge counted once, neighbors and unknown names intact")

        replaced = upload(owner, "retained.png")
        key = root + str(replaced)
        trash = preview(owner, selected(replaced))
        assert apply(owner, trash["token"])["status"] == "completed"
        receipt = preview(owner, selected(replaced, 2, "purge"))
        assert receipt["allowed"] and receipt["expected_freed_bytes"] == len(data)
        put(mc, key, b"untracked replacement")
        failed = apply(owner, receipt["token"])
        assert failed["status"] == "failed" and failed["reason"] == "purge_retry"
        assert not failed["bytes_complete"] and failed["freed_bytes"] == 0
        assert mc("cat", key).stdout == b"untracked replacement"
        put(mc, key, data)
        assert apply(owner, receipt["token"])["freed_bytes"] == len(data)
        assert mc("stat", key, fail=True).returncode
        print("PASS changed original length stops conditional removal and confirmed retry works after repair")

    bad = {**options, "ASTERING_FILES_S3_BUCKET": "absent-test-bucket"}
    with new(db, files, objects=bad) as host:
        owner = drive["client"](host, sid)
        assert not owner("/user/storage").json()["complete"]
        assert not owner(FILES + "?category=previews").json()["complete"]
        assert not owner(FILES).json()["items"][0]["storage_complete"]
        blocked = preview(owner, selected(photo, 1, "clear_previews"))
        assert not blocked["allowed"] and not blocked["token"]
    assert mc("cat", root + str(photo)).stdout == data
    print("PASS unavailable object store reports partial results and refuses irreversible confirmation")


def main():
    verify_lab()
    os.umask(0o077)
    with database("b") as db, TemporaryDirectory() as work, ephemeral() as (options, mc):
        base = Path(work)
        files = base / "files"
        files.mkdir()
        pg = base / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        check(db, files, options, mc)


if __name__ == "__main__":
    main()
