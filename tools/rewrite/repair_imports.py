"""Exercise offline recovery of .81 uploads in an isolated synthetic database."""
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import time

from import_limits import archive
from repair_http import run, sql
from restore import database, dump, manifest, new, old, restore, session, verify_lab
from roundtrip import clients
from tasks_contention import observe


def seed(db, folder):
    zipped = archive("Interrupted legacy import")
    csv = b"Title\nAn original CSV row\n"
    claims = {}
    for user, kind, payload, heartbeat, creator in [
        ("mapper", "vikunja-file", zipped, "NULL", "mapper"),
        ("editor", "csv", csv, "NULL", "editor"),
        ("reader", "csv", csv, "now() AT TIME ZONE 'UTC'", "reader"),
        ("visitor", "csv", csv, "NULL", "editor"),
    ]:
        owner, file, claim = map(int, sql(db, f"""
            WITH original AS (
                INSERT INTO files(name,mime,size,created,created_by_id)
                SELECT '{kind}-import','application/octet-stream',{len(payload)},
                    now() AT TIME ZONE 'UTC',id FROM users WHERE username='{creator}'
                RETURNING id
            )
            INSERT INTO migration_status(user_id,active_user_id,started_at,heartbeat_at,migrator_name,upload_file_id)
            SELECT u.id,u.id,(now() AT TIME ZONE 'UTC')-interval '2 hours',{heartbeat},'{kind}',original.id
            FROM users u CROSS JOIN original WHERE username='{user}'
            RETURNING user_id,upload_file_id,id
        """).split("|"))
        (folder / str(file)).write_bytes(payload)
        claims[user] = (owner, file, claim, payload)
    return claims


def preview(db, folder, claim, *, state="ready", **extra):
    report = run(db, folder, "import-uploads", str(claim), "--dry-run", **extra).decode().strip()
    assert f"dry_run=true status_id={claim} state={state}" in report, report
    token = re.search(r"\bconfirmation=([a-f0-9]{64})$", report)
    assert bool(token) == (state == "ready"), report
    return token[1] if token else None


def exercise(db, folder):
    claims = seed(db, folder)
    owner, file, claim, payload = claims["mapper"]
    editor, fresh, unknown = (claims[name][2] for name in ("editor", "reader", "visitor"))

    def apply(target, token, *, fail=False):
        return run(db, folder, "import-uploads", str(target), "--confirm", token, fail=fail)

    before = manifest(db, folder)
    counts = run(db, folder, "import-uploads", "--dry-run").decode()
    assert "ready=2 fresh=1 lease_disabled=0 unrecognized=1" in counts, counts
    assert f"ready_status_ids={claim},{editor} " in counts, counts
    initial = preview(db, folder, claim)
    preview(db, folder, fresh, state="fresh")
    preview(db, folder, unknown, state="unrecognized")
    preview(db, folder, claim, state="lease_disabled", MIGRATION_CLAIMTIMEOUT="0")
    run(db, folder, "import-uploads", "--dry-run", MIGRATION_CLAIMTIMEOUT="4000000h", fail=True)
    run(db, folder, "import-uploads", str(claim), fail=True)
    apply(fresh, initial, fail=True)
    apply(unknown, initial, fail=True)
    apply(claim, "0" * 64, fail=True)
    assert manifest(db, folder) == before
    print("PASS dry-run inventory, fresh heartbeat, disabled and unrepresentable lease, ownership, invalid confirmation")

    sql(db, f"UPDATE migration_status SET heartbeat_at=now() AT TIME ZONE 'UTC' WHERE id={claim}")
    preview(db, folder, claim, state="fresh")
    revived = manifest(db, folder)
    apply(claim, initial, fail=True)
    assert manifest(db, folder) == revived
    sql(db, f"UPDATE migration_status SET heartbeat_at=NULL WHERE id={claim}")
    before = manifest(db, folder)
    apply(claim, initial, fail=True)
    token = preview(db, folder, claim)
    assert token != initial
    with observe(db) as query:
        assert query("SELECT current_database()") == db
        apply(claim, token, fail=True)
    assert manifest(db, folder) == before
    print("PASS renewed heartbeat and idle database session block stale or online confirmation")

    others = f"SELECT row_to_json(m) FROM migration_status m WHERE id<>{claim} ORDER BY id"
    untouched = sql(db, others)
    assert f"released=1 retained_file_id={file}".encode() in apply(claim, token)
    after = manifest(db, folder)
    assert before[0] == after[0] and before[2] == after[2]
    assert {name for name, digest in before[1].items() if after[1][name] != digest} == {
        "drive_files", "migration_status",
    }
    assert sql(db, others) == untouched
    assert sql(db, f"""
        SELECT owner_id,category,pinned,revision,purging,trashed_at IS NULL
        FROM drive_files WHERE file_id={file}
    """) == f"{owner}|Recovered imports|f|1|f|t"
    assert sql(db, f"""
        SELECT active_user_id IS NULL,upload_file_id IS NULL,finished_at IS NOT NULL,error_kind
        FROM migration_status WHERE id={claim}
    """) == "t|t|t|interrupted"
    assert b"released=0" in apply(claim, token)
    preview(db, folder, claim, state="already_released")
    assert manifest(db, folder) == after
    print("PASS one account released, original rows and bytes retained, other claims intact, retry is idempotent")

    editor_owner, editor_file = claims["editor"][:2]
    sql(db, f"""INSERT INTO drive_files(file_id,owner_id,category,pinned,revision,purging)
               VALUES({editor_file},{editor_owner},'Personal archive',true,4,false)""")
    existing = manifest(db, folder)
    assert f"released=1 retained_file_id={editor_file}".encode() in apply(editor, preview(db, folder, editor))
    retained = manifest(db, folder)
    assert existing[0] == retained[0] and existing[2] == retained[2]
    assert {name for name, digest in existing[1].items() if retained[1][name] != digest} == {"migration_status"}
    print("PASS repair reuses the existing same-owner Drive entry with its metadata intact")

    # Keep the unrelated unknown legacy claim live while Go cleanup starts.
    # The recovered claim retains the exact DB and filesystem state from repair.
    sql(db, f"UPDATE migration_status SET heartbeat_at=now() AT TIME ZONE 'UTC' WHERE id={unknown}")
    for server in (old, new):
        with server(db, folder) as base:
            mapper = session(base, "mapper")
            reader = session(base, "reader")
            route = f"/drive/files/{file}/download"
            assert mapper(route).content == payload
            assert reader(route, code=None).status_code in (403, 404)
            receipt = mapper("/migration/vikunja-file/status").json()
            assert receipt["id"] == claim and receipt["error_kind"] == "interrupted", receipt
            if server is new:
                call, operator, live = clients(base, ("mapper", "reader"))
                route = base + "/v2/migration/csv/migrate"
                data = {"config": '{"mapping":[{"column_index":0,"attribute":"title"}]}'}
                content = {"import": ("retry.csv", b"Title\nRecovered slot retry\n")}
                with operator, live:
                    busy = live.post(route, data=data, files=content, timeout=12)
                    assert busy.status_code == 412 and busy.json()["code"] == 14005, busy.status_code
                    result = operator.post(route, data=data, files=content, timeout=12)
                    assert result.status_code == 200, result.status_code
                    for _ in range(100):
                        receipt = call("/migration/csv/status")
                        if receipt["id"] > 0 and not receipt["finished_at"].startswith("0001"):
                            assert receipt["error_kind"] == "", receipt
                            break
                        time.sleep(.1)
                    else:
                        raise TimeoutError("Resubmitted import did not finish")
    assert (folder / str(file)).read_bytes() == payload
    print("PASS actual .81 and candidate owner download, cross-account refusal and interrupted receipt; candidate import retry completed")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory(prefix="astering3-import-repair-") as temporary:
        directory = Path(temporary)
        source = directory / "baseline.pgdump"
        restore(db, source, dump("reference", source))
        folder = directory / "files"
        folder.mkdir()
        exercise(db, folder)
