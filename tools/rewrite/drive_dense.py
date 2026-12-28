"""Production Drive review with private disposable .81 data and a loopback Rust process."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from restore import ROOT, candidate_binary, database, dump, new, restore, session, verify_lab
from traffic_http import sql


def run(browser, options):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("LAB_", "ASTERING_", "DATABASE_"))}
    sp.run(["node", ROOT / "tools/rewrite/drive" / browser], cwd=ROOT / "web",
           env=env, input=json.dumps(options), text=True, timeout=540, check=True)


def fixture(db, files):
    art = files.parent / "art"
    art.mkdir()
    run("dense-samples.mjs", {"art": str(art)})
    pictures = [(art / f"{n}.jpg").read_bytes() for n in range(23)]
    digest = sha256()
    for data in pictures:
        assert data.startswith(b"\xff\xd8") and len(data) > 8000
        digest.update(data)
    print("23 encoded JPEG samples", digest.hexdigest())
    # Each record has its own file. No shared inodes or precomputed previews.
    lengths = ", ".join(f"({n},{len(data)})" for n, data in enumerate(pictures))
    text = b"survey log\n"
    for i in range(1, 6138):
        (files / str(i)).write_bytes(text if i % 11 == 0 else pictures[i % 23])
    sql(db, f"""
        INSERT INTO files (id,name,mime,size,created,created_by_id)
        SELECT i, CASE WHEN i > 6020 THEN 'guest-sheet-' ELSE 'skyline-' END ||
                  lpad(i::text,5,'0') || CASE WHEN i % 11=0 THEN '.txt' ELSE '.jpg' END,
          CASE WHEN i % 11=0 THEN 'text/plain' ELSE 'image/jpeg' END,
          CASE WHEN i % 11=0 THEN {len(text)} ELSE samples.n END,
          '2026-01-01'::timestamp + i * interval '1 minute',u.id
        FROM generate_series(1,6137) i JOIN users u ON u.username=CASE WHEN i>6020 THEN 'visitor' ELSE 'mapper' END
        JOIN (VALUES {lengths}) samples(num,n) ON i % 23=samples.num;
        SELECT setval('files_id_seq',6137);
        INSERT INTO drive_files (file_id,owner_id,category,pinned,trashed_at,revision)
        SELECT id,created_by_id,
          CASE WHEN id>6020 THEN 'Visitor' WHEN id%3=0 THEN 'Terrain' ELSE 'Zone-'||lpad(id::text,5,'0') END,
          id%100=0,CASE WHEN id BETWEEN 6002 AND 6020 THEN '2026-01-10'::timestamp END,1
        FROM files;
        ANALYZE files; ANALYZE drive_files;
    """)
    assert sql(db, "SELECT count(*) FROM files") == "6137"


def check(base, files, options):
    owner = session(base, "mapper")
    other = session(base, "visitor")
    rows = owner("/drive/files").json()
    assert rows["total"] == 6001 and rows["files"][0]["file_id"] == 6000
    assert len(rows["categories"]) > 4000 and "Visitor" not in rows["categories"]
    assert owner("/drive/files?trash=true").json()["total"] == 19
    assert other("/drive/files").json()["total"] == 117
    pid = owner("/projects", body={"title": "Synthetic survey"}, code=201).json()["id"]
    task = owner(f"/projects/{pid}/tasks", body={"title": "Skyline proof"}, code=201).json()["id"]
    aid = owner("/drive/files/6000/attach", body={"revision": 1, "task_id": task}).json()["id"]
    path = f"/tasks/{task}/attachments/{aid}"
    before = (files / "6000").read_bytes()
    assert owner(path).content == before
    for where in (path, "/drive/files/6000/download", "/drive/files/6000/preview"):
        assert other(where, code=None).status_code in (403, 404)
    print("PASS directory", rows["total"], "files", len(rows["categories"]), "categories, 19 trash, 117 other")
    run("dense.mjs", dict(options, base=base.removesuffix("/api"), task=task,
                          password=os.environ["LAB_LOGIN"], uid=owner("/user").json()["id"]))
    assert owner(path).content == owner("/drive/files/6000/download").content == before
    assert owner("/drive/files").json()["total"] == 6001
    print("PASS original and task attachment retained byte-for-byte")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["profile", "journey", "all"])
    parser.add_argument("--probe", action="store_true", help="Report known pre-fix UX failures without accepting them.")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    out = Path(os.environ["DRIVE_EVIDENCE"]).resolve()
    assert web.is_relative_to(lab) and out.is_relative_to(lab)
    out.mkdir(mode=0o700, exist_ok=False)
    print("Rust", sha256(candidate_binary().read_bytes()).hexdigest())
    print("Web", sha256((web / ".vite/manifest.json").read_bytes()).hexdigest())
    with TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        pg = root / "dump"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        fixture(db, files)
        with new(db, files, web_root=web) as base:
            check(base, files, dict(folder=str(out), mode=args.mode, probe=args.probe))


if __name__ == "__main__":
    main()
