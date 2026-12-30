"""Verify lost-response handling through two HTTP servers on a disposable .81 clone."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import subprocess
from tempfile import TemporaryDirectory
from threading import Barrier
from uuid import uuid4

import requests

from restore import candidate_binary, database, dump, new, old, restore, verify_lab
from roundtrip import clients
from traffic_http import config, sql


def create(base, who, key, fields, status=201):
    with requests.Session() as client:
        client.trust_env = False
        if key is not None:
            client.headers["Idempotency-Key"] = key
        if who is not None:
            client.headers["Authorization"] = who.headers["Authorization"]
        reply = client.post(base + "/v2/notes", json=fields, timeout=15)
    assert reply.status_code == status, (status, reply.status_code)
    if status == 409:
        assert reply.json()["detail"] == "note_creation_conflict"
    return reply.json()


def run():
    verify_lab()
    os.umask(0o077)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "blank"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()

        def migrate(action, blocked=False):
            result = subprocess.run(
                [candidate_binary(), "migrate", action],
                env=config(db, files),
                capture_output=True,
                timeout=40,
            )
            assert (result.returncode != 0) == blocked, (action, result.returncode)
            return result.stdout.strip()

        def count(table="aster_notes"):
            return int(sql(db, "SELECT count(*) FROM public." + table))

        table = "astering_note_creations"
        before = count()
        key = str(uuid4())
        body = {"title": "晨间记事", "content": "内容 41", "pinned": True}
        with new(db, files) as base:
            _, first, *_ = clients(base, ("mapper",))
            create(base, first, key, body, 503)
            assert count() == before
            assert sql(db, "SELECT to_regclass('public.astering_note_creations') IS NULL") == "t"
        # Old documents are written by the old service before the explicit
        # migration. 3.4 records authorship on every successful save.
        with old(db, files) as base:
            _, first, *_ = clients(base, ("mapper",))
            legacy_id = create(base, first, None, body)["id"]
            assert count() == before + 1
        print("PASS unkeyed .81 creation, keyed write refused before migration, no auto-DDL")
        migrate("up")
        migrate("up")
        assert b"0009_note_creations\tapplied" in migrate("list")
        assert count(table) == 0
        with new(db, files) as a, new(db, files) as b:
            req, first, other = clients(a, ("mapper", "reader"))
            _, second, *_ = clients(b, ("mapper",))
            previous = req(f"/notes/{legacy_id}")
            assert previous["content"] == body["content"] and previous["role"] == "owner"
            assert not previous["shared"] and previous["member_count"] == 1
            single = create(a, first, None, body)
            assert not single["shared"] and single["revision"] == 1
            req(f"/notes/{single['id']}", method="DELETE", status=204)
            spec = first.get(a + "/v2/openapi.json", timeout=15).json()
            operation = spec["paths"]["/notes"]["post"]
            assert {"409", "503"} <= set(operation["responses"])
            assert any(
                row["in"] == "header" and row["name"] == "Idempotency-Key" and not row["required"]
                for row in operation["parameters"]
            )
            create(a, None, key, body, 401)
            create(a, first, "", body, 400)
            create(a, first, "00000000-0000-0000-0000-000000000000", body, 400)
            create(a, first, key, {**body, "title": ""}, 422)
            assert count(table) == 0 and count() == before + 1
            latch = Barrier(8)

            def attempt(i):
                latch.wait(timeout=10)
                return create(
                    a if i % 2 else b,
                    first if i % 2 else second,
                    key.upper() if i % 3 else key,
                    body,
                )

            with ThreadPoolExecutor(8) as pool:
                results = list(pool.map(attempt, range(8)))
            saved = results[0]
            assert all(item == saved for item in results)
            assert saved["id"] != legacy_id and saved["revision"] == 1
            assert count(table) == 1 and count() == before + 2
            assert create(a, first, key, {**body, "title": " 晨间记事 "}) == saved
            for change in ({"title": "不同标题"}, {"content": "内容 42"}, {"pinned": False}):
                create(b, second, key, {**body, **change}, 409)
            assert count(table) == 1 and count() == before + 2
            print(
                "PASS eight simultaneous POSTs, two processes and sessions, one creation; different data refused"
            )
            path = "/notes/" + str(saved["id"])
            req(path, who=other, status=404)
            separate = create(a, other, key, body)
            assert separate["id"] != saved["id"]
            assert count(table) == 2 and count() == before + 3
            req("/notes/" + str(separate["id"]), status=404)
            req(path, {**body, "content": "其他设备已编辑", "expected_revision": 1}, method="PUT")
            create(b, second, key, body, 409)
            assert req(path)["content"] == "其他设备已编辑"
            req(path + "?expected_revision=2", method="DELETE", status=204)
            create(a, first, key, body, 409)
            assert count() == before + 2 and count(table) == 2
            assert create(b, other, key, body) == separate
            print("PASS same key in a second account, no cross-read, no overwrite or resurrection")
        with new(db, files) as base:
            _, reader, *_ = clients(base, ("reader",))
            assert create(base, reader, key, body) == separate
        migrate("rollback-additions", blocked=True)
        assert count(table) == 2 and b"0009_note_creations\tapplied" in migrate("list")
        # Only the disposable lab table's server clock is advanced here.
        sql(db, "UPDATE public.astering_note_creations SET expires_at=now()-interval '1 minute'")
        with new(db, files) as base:
            _, reader, *_ = clients(base, ("reader",))
            create(base, reader, key, body, 409)
            new_id = create(base, reader, str(uuid4()), body)["id"]
            assert new_id != separate["id"] and count(table) == 1 and count() == before + 3
        sql(db, "UPDATE public.astering_note_creations SET expires_at=now()-interval '1 minute'")
        migrate("rollback-additions")
        assert sql(db, "SELECT to_regclass('public.astering_note_creations') IS NULL") == "t"
        assert count() == before + 3
        migrate("up")
        assert count(table) == 0 and count() == before + 3
        print(
            "PASS process restart, locked rollback while unexpired, expiry sweep, down + up leaves all articles"
        )


if __name__ == "__main__":
    run()
