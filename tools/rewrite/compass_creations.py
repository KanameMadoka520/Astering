"""Verify Compass creation receipts on two processes sharing only an isolated lab copy."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import subprocess
from tempfile import TemporaryDirectory
from threading import Barrier
from uuid import uuid4

import requests

from restore import candidate_binary, database, drive, dump, new, old, restore, verify_lab
from roundtrip import clients
from traffic_http import config, sql


def post(host, user, space, key, fields, status=201):
    with requests.Session() as client:
        client.trust_env = False
        if key is not None:
            client.headers["Idempotency-Key"] = key
        if user is not None:
            client.headers["Authorization"] = user.headers["Authorization"]
        reply = client.post(host + "/v2" + space + "/entries", json=fields, timeout=15)
    assert reply.status_code == status, (status, reply.status_code)
    if status in (409, 503):
        suffix = "conflict" if status == 409 else "unavailable"
        assert reply.json()["detail"] == "compass_creation_" + suffix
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

        table = "astering_compass_creations"

        def count(name=table):
            return int(sql(db, "SELECT count(*) FROM public." + name))

        entries = "compass_entries"
        spaces = "/compass/spaces"
        before = count(entries)
        key = str(uuid4())
        body = dict(
            title="  晨间札记  ",
            category=" 路线 ",
            kind="note",
            content="<p>捕捉片刻</p>",
            tags=["观察", "　观察　", ""],
            pinned=True,
        )

        with old(db, files) as base:
            req, first = clients(base, ("mapper",))
            personal = spaces + "/" + str(req(spaces, {"title": "轨迹"}, status=201)["id"])
            legacy_id = post(base, first, personal, None, body)["id"]
            assert count(entries) == before + 1
        with new(db, files) as base:
            req, first = clients(base, ("mapper",))
            assert req(personal + "/entries", status=500)
            post(base, first, personal, key, body, 503)
            assert count(entries) == before + 1
            assert sql(db, f"SELECT to_regclass('public.{table}') IS NULL") == "t"
        print("PASS old unkeyed creation and modern Compass reads/writes fail closed before migration")
        migrate("up")
        migrate("up")
        assert b"0010_compass_creations\tapplied" in migrate("list")
        assert count() == 0
        with new(db, files) as a, new(db, files) as b:
            req, first, reader = clients(a, ("mapper", "reader"))
            _, second, writer = clients(b, ("mapper", "reader"))
            spec = first.get(a + "/v2/openapi.json", timeout=15).json()
            operation = spec["paths"][spaces + "/{space}/entries"]["post"]
            assert {"409", "503"} <= set(operation["responses"])
            assert any(
                row["in"] == "header" and row["name"] == "Idempotency-Key" and not row["required"]
                for row in operation["parameters"]
            )
            post(a, None, personal, key, body, 401)
            post(a, first, personal, "short", body, 400)
            post(a, first, personal, key, {**body, "title": ""}, 422)
            post(a, reader, personal, key, body, 403)
            assert count() == 0
            latch = Barrier(8)

            def attempt(i):
                latch.wait(timeout=10)
                return post(
                    a if i % 2 else b,
                    first if i % 2 else second,
                    personal,
                    key.upper() if i % 3 else key,
                    body,
                )

            with ThreadPoolExecutor(8) as pool:
                results = list(pool.map(attempt, range(8)))
            saved = results[0]
            assert all(item == saved for item in results)
            assert saved["id"] != legacy_id and saved["revision"] == 1
            assert count() == 1 and count(entries) == before + 2
            normalized = dict(body, title="晨间札记", category="路线", tags=["观察"])
            assert post(b, second, personal, key, normalized) == saved
            for field, value in dict(
                title="新名",
                kind="action",
                theme="solar",
                category="行动",
                content="<p>改变</p>",
                tags=["路径"],
                pinned=False,
                quote="引句",
                subtitle="副题",
                state="archived",
            ).items():
                post(a, first, personal, key, {**body, field: value}, 409)
            assert count() == 1 and count(entries) == before + 2
            original = "/compass/entries/" + str(saved["id"])
            assert req(original, dict(saved, title="另一设备"), method="PUT")["revision"] == 2
            post(b, second, personal, key, body, 409)
            print("PASS 8 concurrent creates, normalized fields, changed payloads and revision")
            team = "/teams/" + str(req("/teams", {"name": "协作"}, status=201)["id"])
            req(team + "/members", {"username": "reader"}, status=201)
            shared = (
                spaces
                + "/"
                + str(
                    req(
                        spaces,
                        {"title": "共享轨迹", "team_id": int(team.split("/")[-1])},
                        status=201,
                    )["id"]
                )
            )
            post(a, first, shared, key, body, 409)
            file = reader.post(
                a + "/v2/drive/files",
                files={"file": ("poster.png", drive["png"](), "image/png")},
                timeout=12,
            )
            assert file.status_code == 200
            fid = file.json()["file_id"]
            image = f'<img data-compass-image="{fid}" alt="图">'
            illustrated = dict(body, content=body["content"] + image + image)
            record = post(a, reader, shared, key, illustrated)
            assert record["max_permission"] == 1 and record["image_count"] == 1
            assert post(b, writer, shared, key, illustrated) == record
            assert count() == 2 and count(entries) == before + 3
            eid = int(record["id"])
            for rel in ["compass_revisions", "compass_entry_media"]:
                assert sql(db, f"SELECT count(*) FROM public.{rel} WHERE entry_id={eid}") == "1"
            req(team + "/members/reader", method="DELETE", status=204)
            post(b, writer, shared, key, illustrated, 403)
            assert (
                first.get(a + "/v2" + shared + f"/images/{fid}", timeout=10).content
                == drive["png"]()
            )
            path = "/compass/entries/" + str(eid)
            assert req(path, dict(record, state="trashed"), method="PUT")["revision"] == 2
            req(path + "?revision=2", method="DELETE", status=204)
            req(team + "/members", {"username": "reader"}, status=201)
            post(b, writer, shared, key, illustrated, 409)
            assert count() == 2 and count(entries) == before + 2
            print(
                "PASS different accounts, no extra revision or media, membership loss and deletion"
            )
            stable = str(uuid4())
            fresh = post(a, first, personal, stable, body)
        with new(db, files) as base:
            _, first = clients(base, ("mapper",))
            assert post(base, first, personal, stable, body) == fresh
        migrate("rollback-additions", blocked=True)
        assert count() == 3 and b"0010_compass_creations\tapplied" in migrate("list")
        sql(db, f"UPDATE public.{table} SET expires_at=now()-interval '1 minute'")
        with new(db, files) as base:
            _, first = clients(base, ("mapper",))
            post(base, first, personal, stable, body, 409)
            assert post(base, first, personal, str(uuid4()), body)["id"] != fresh["id"]
            assert count() == 1 and count(entries) == before + 4
        sql(db, f"UPDATE public.{table} SET expires_at=now()-interval '1 minute'")
        migrate("rollback-additions")
        assert sql(db, f"SELECT to_regclass('public.{table}') IS NULL") == "t"
        assert count(entries) == before + 4
        migrate("up")
        assert count() == 0 and count(entries) == before + 4
        print("PASS restart, unexpired rollback refusal, expiry sweep and down + up preservation")


if __name__ == "__main__":
    run()
