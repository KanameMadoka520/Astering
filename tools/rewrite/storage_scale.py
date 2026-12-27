"""Verify the .81 file-count boundary on a dedicated, disposable database.

Only a few files exist on disk. Every other row intentionally exercises the
missing-original flag. Timings are observations, not interactive benchmarks.
"""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from uuid import uuid4

from restore import created, database, drive, dump, lab, new, old, restore, verify_lab
from traffic_http import sql

FILES = "/user/storage/files"
DRIVE = "/drive/files"
INDEX = "X-Astering-Drive-Index"


def register(base):
    who = "scale" + uuid4().hex[:12]
    data = {"username": who, "password": uuid4().hex}
    signup = lab["call"](base, "/v2/register", code=201, data={**data, "email": who + "@example.test"})
    uid = signup.json()["id"]
    assert type(uid) is int and uid > 0
    return uid, lab["call"](base, "/v2/login", data=data).json()["token"]


def seed(db, files, owner, other, start):
    assert db in created and start > 0
    sql(db, f"""BEGIN;
        INSERT INTO files(id,name,mime,size,created,created_by_id)
        SELECT {start}+n,'boundary-'||lpad(n::text,6,'0'),'image/png',7,
               timestamp '2026-01-01' + interval '1 second'*n,
               CASE WHEN n=1 THEN {other} ELSE {owner} END
          FROM generate_series(1,100002) n;
        INSERT INTO drive_files(file_id,owner_id,category,pinned,trashed_at)
        SELECT {start}+n,CASE WHEN n>=100001 THEN {other} ELSE {owner} END,
               'batch-'||(n%111), n IN(1,2), CASE WHEN n=3 THEN timestamp '2026-01-02' END
          FROM generate_series(1,100002) n;
        COMMIT;
        ANALYZE files;
        ANALYZE drive_files""")
    cache = files / "previews"
    cache.mkdir(exist_ok=True)
    for n, length in [(1, 21), (99999, 31), (100000, 41), (100001, 51), (100002, 61)]:
        (files / str(start+n)).write_bytes(b"fixture")
        (cache / f"{start+n}_sm").write_bytes(b"x" * length)
    (cache / f"0{start+1}_lg").write_bytes(b"ignore")
    (cache / f"{start+1}_sm.bak").write_bytes(b"ignore")


def check(base, role, start, count, ids):
    owner, other = (drive["client"](base, token) for token in ids)
    times = {}

    def timed(name, path):
        begin = perf_counter()
        r = owner(path)
        times[name] = round(1000 * (perf_counter()-begin))
        assert "no-store" in r.headers.get("Cache-Control", "")
        return r.json()

    complete = count == 100000
    stats = timed("summary", "/user/storage")
    assert stats["file_count"] == stats["drive_file_count"] == 100000
    assert stats["original_file_bytes"] == 700000 and stats["preview_bytes"] == 93
    assert stats["trash_count"] == 1 and stats["trash_bytes"] == 7
    assert stats["complete"] is complete
    page = timed("previews", FILES+"?category=previews&sort_by=preview_bytes&per_page=2")
    assert page["complete"] is complete and page["total"] == 3 and page["total_pages"] == 2
    assert [(r["file_id"]-start,r["preview_bytes"]) for r in page["items"]] == [(100000,41),(99999,31)]
    assert all(r["storage_complete"] for r in page["items"])
    last = timed("last", FILES+"?sort_by=name&order_by=asc&per_page=25&page=4001")
    assert last["complete"] and last["total"] == count
    assert [r["file_id"]-start for r in last["items"]] == ([] if complete else [100001])
    assert not owner(FILES + "?q=boundary-000004").json()["items"][0]["storage_complete"]
    if not complete:
        # A filter is applied before the preview inventory budget.
        found = owner(FILES+"?category=previews&q=boundary-100001").json()
        assert found["complete"] and found["total"] == 1 and found["items"][0]["preview_bytes"] == 51
    listing = timed("drive", DRIVE)
    assert listing["total"] == count-1 and listing["bytes"] == count*7
    assert [r["file_id"]-start for r in listing["files"][:3]] == [2,1,count]
    assert len(listing["files"]) == 60 and len(listing["categories"]) == 111
    tail = timed("drive_last", DRIVE+"?page=1667")
    assert len(tail["files"]) == count - 1 - 99960
    assert tail["files"][-1]["file_id"] == start+4
    for n in (833, 834, 1666, 1668):
        page = owner(DRIVE + f"?page={n}").json()
        top = count - ((n-1)*60 - 2)
        assert [r["file_id"]-start for r in page["files"]] == list(range(top, max(3,top-60), -1))
        assert page["total"] == count-1 and page["bytes"] == count*7
    for query, expected in [("?trash=true", [3]), ("?pinned=true", [2,1]),
                            ("?search=boundary-000004", [4])]:
        page = owner(DRIVE + query).json()
        assert [r["file_id"]-start for r in page["files"]] == expected
    assert not owner(DRIVE+"?file_id="+str(start+100002)).json()["files"]
    foreign = other(FILES+"?category=previews").json()
    assert foreign["complete"] and foreign["total"] == 100002-count
    assert sorted(x["file_id"]-start for x in foreign["items"]) == list(range(count+1, 100003))
    if role == "rust":
        initial = owner(DRIVE, **{INDEX:"unknown"})
        index = initial.headers[INDEX]
        assert initial.json()["categories"] == listing["categories"] and len(index) == 64
        fresh = owner(DRIVE+"?page=1667", **{INDEX:index})
        assert fresh.headers[INDEX] == "unchanged" and not fresh.json()["categories"]
        assert fresh.json()["files"] == tail["files"]
        assert other(DRIVE, **{INDEX:index}).json()["categories"]
    print("PASS", role, count, "files, preview budget, page boundary, original flags, owners, ms", times)


def main():
    verify_lab()
    os.umask(0o077)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        files = root / "files"
        files.mkdir()
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        with new(db, files, enable_registration=True) as host:
            owner, first = register(host)
            other, second = register(host)
        start = int(sql(db, "SELECT coalesce(max(id),0)+1000 FROM files"))
        seed(db, files, owner, other, start)
        for count in (100000, 100001):
            if count > 100000:
                # The uploader already owned the original but has no access to
                # the transferred Drive record before this ownership change.
                changed = sql(db, f"""UPDATE drive_files SET owner_id={owner},revision=revision+1
                    WHERE owner_id={other} AND file_id={start+count} RETURNING owner_id""")
                assert changed == str(owner)
            for role, run in (("legacy", old), ("rust", new)):
                with run(db, files) as host:
                    check(host, role, start, count, (first,second))


if __name__ == "__main__":
    main()
