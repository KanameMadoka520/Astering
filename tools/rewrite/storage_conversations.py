"""Private 10,000-chat .81 storage listing and purge checks on a disposable DB."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from restore import database, drive, dump, new, old, restore, verify_lab
from storage_objects import apply, preview, selected, storage
from storage_scale import register

COUNT = 10_000
CHATS = storage["chats"]
NORMALIZED = storage["identity"]["normalized"]


def chat(n):
    return f"018cf7ac-cee6-798d-9888-{n:012d}"


class Corpus:
    """The same wire format as conversations/tests/legacy/main.go, lab key only."""
    def __init__(self, files, owner):
        self.dir = files / ".tcymc-ai/conversations" / str(owner)
        self.dir.mkdir(parents=True)
        self.owner = owner
        self.storage = AESGCM(sha256(("tcymc-ai-settings-v1:" + os.environ["LAB_SECRET"]).encode()).digest())

    def path(self, n):
        return self.dir / (chat(n) + ".enc")

    def record(self, n, prefix="Atlas", hidden=None):
        stamp = datetime(2026, 12, 27, tzinfo=timezone.utc) - timedelta(minutes=n // 2)
        data = {"id": chat(n), "updated": stamp.isoformat(), "created": stamp.isoformat(),
                "title": f"{prefix} 轨迹 {n:05d}", "pinned": n % 17 == 0,
                "archived": n % 10 == 0, "turns": [], "contexts": [],
                "hidden": "private-body-" + "x" * 2048}
        if hidden:
            data["contexts"] = [[{"role": "user", "attachments": [{
                "id": "a" * 64, "mime": "image/png", "size": 1,
                "name": "photo.png", "drive_file_id": hidden}]}]]
        plain = json.dumps(data, ensure_ascii=False).encode()
        nonce = os.urandom(12)
        sealed = nonce + self.storage.encrypt(nonce, plain, f"conversation:{self.owner}:{chat(n)}".encode())
        self.path(n).write_bytes(sealed)
        return len(sealed)


def listing(who, client, size):
    times = {}

    def page(tag, query, expected, length):
        begin = perf_counter()
        response = client(CHATS + "?" + query)
        times[tag] = round(1000 * (perf_counter() - begin), 1)
        assert "no-store" in response.headers["Cache-Control"]
        assert b"private-body-" not in response.content
        result = NORMALIZED(response)
        assert result["total"] == expected and len(result["items"]) == length, (tag, result["total"], len(result["items"]), result["per_page"])
        assert result["complete"] and result["unreadable_count"] == 0, tag
        return result

    summary = client("/user/storage").json()
    assert summary["conversation_count"] == COUNT and summary["conversation_bytes"] == size
    first = page("cold", "sort_by=title&order_by=asc&per_page=25", COUNT, 25)
    assert first["items"][0]["id"] == chat(0)
    samples = []
    for i in range(3):
        q = page("repeat", "sort_by=title&order_by=asc&per_page=25", COUNT, 25)
        assert q == first
        samples.append(times["repeat"])
    times["repeat"] = median(samples)
    last = page("last", "sort_by=title&order_by=asc&per_page=25&page=400", COUNT, 25)
    assert last["items"][-1]["id"] == chat(COUNT-1)
    archive = page("archive", "scope=archived&sort_by=updated&per_page=25&page=40", COUNT//10, 25)
    active = page("active", "scope=active&running=idle&sort_by=bytes&per_page=25", COUNT*9//10, 25)
    matched = page("search", "q=AtLaS+轨迹+099&per_page=25&page=4", 100, 25)
    print("PASS", who, "10k encrypted records, title/updated/bytes pages, search, ms", times)
    return first, last, archive, active, matched


def invalidation(records, other_records, client, other, first):
    # The same account record is rewritten in place with identical length and mtime.
    original = first["items"][0]
    choice = selected(chat(0), original["revision"], "delete", "conversation")
    ticket = preview(client, choice)["token"]
    assert ticket and not preview(other, choice)["allowed"]
    initial = records.path(0).stat()
    assert records.record(0, "Cross") == initial.st_size
    os.utime(records.path(0), ns=(initial.st_atime_ns, initial.st_mtime_ns))
    page = client(CHATS + "?q=cross").json()
    assert page["complete"] and page["total"] == 1
    assert page["items"][0]["revision"] != original["revision"]
    assert apply(client, ticket)["reason"] == "changed" and records.path(0).exists()
    assert other(CHATS).json()["items"][0]["title"].startswith("Other")
    # A foreign authenticated ciphertext at the same filename cannot be projected.
    records.path(0).write_bytes(other_records.path(0).read_bytes())
    denied = client(CHATS + "?q=other").json()
    assert not denied["complete"] and denied["unreadable_count"] == 1 and not denied["items"]
    records.record(0, "Cross")
    assert client(CHATS + "?q=cross").json()["total"] == 1
    records.path(0).unlink()
    empty = client(CHATS + "?q=cross").json()
    assert empty["complete"] and not empty["items"]
    records.record(0, "Cross")
    assert client(CHATS + "?q=cross").json()["total"] == 1
    # Sparse placeholder: no record body should be read after exhausting the
    # inventory budget, no matter how many of the other files were reused.
    with records.path(0).open("wb") as stream:
        stream.truncate(256 * 1024 * 1024 + 1)
    oversized = client(CHATS + "?q=cross").json()
    assert not oversized["complete"] and not oversized["items"]
    records.record(0, "Cross")
    print("PASS owner isolation, changed ciphertext invalidates even with same length and mtime")


def cleanup(records, client):
    def upload():
        form = {"file": ("sample.png", drive["png"](), "image/png")}
        fid = client("/drive/files", files=form).json()["file_id"]
        assert apply(client, preview(client, selected(fid))["token"])["status"] == "completed"
        receipt = preview(client, selected(fid, 2, "purge"))
        assert receipt["allowed"]
        return fid, receipt["token"]

    (held, keep), (_, free), (_, third) = [upload() for _ in range(3)]
    # Simulate an old encrypted record referencing the object with no SQL pin.
    records.record(0, hidden=held)
    begin = perf_counter()
    outcomes = client(storage["execute"], body={"confirm": True, "tokens": [keep, free, third]}).json()["items"]
    elapsed = round(1000 * (perf_counter() - begin), 1)
    assert outcomes[0]["reason"] == "in_use"
    assert all(v["status"] == "completed" for v in outcomes[1:])
    assert records.dir.parents[2].joinpath(str(held)).exists()
    print("PASS purge protects unpinned legacy attachment, independent files freed, three items ms", elapsed)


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
        with new(db, files, enable_registration=True) as host:
            uid, sid = register(host)
            uid2, sid2 = register(host)
        records, other_records = Corpus(files, uid), Corpus(files, uid2)
        size = sum(records.record(n) for n in range(COUNT))
        other_records.record(0, "Other")
        with old(db, files) as host:
            legacy = listing(".81", drive["client"](host, sid), size)
        with new(db, files) as host:
            client, other = (drive["client"](host, token) for token in (sid, sid2))
            current = listing("Rust", client, size)
            assert current == legacy
            invalidation(records, other_records, client, other, current[0])
            cleanup(records, client)


if __name__ == "__main__":
    main()
