"""Only disposable copies. Verify single / bulk task creation with ambiguous receipts."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import subprocess
from tempfile import TemporaryDirectory
from threading import Barrier
from uuid import uuid4

import requests

from restore import candidate_binary, database, dump, new, restore, verify_lab
from roundtrip import clients
from traffic_http import config, sql


def post(host, session, project, key, data, status=201):
    path = f"/v2/projects/{project}/tasks"
    if "tasks" in data:
        path += "/bulk"
    with requests.Session() as client:
        client.trust_env = False
        if session is not None:
            client.headers["Authorization"] = session.headers["Authorization"]
        if key is not None:
            client.headers["Idempotency-Key"] = key
        res = client.post(host + path, json=data, timeout=20)
    assert res.status_code == status, (path, status, res.status_code)
    if status in (409, 503):
        assert res.json()["detail"] == (
            "task_creation_conflict" if status == 409 else "task_creation_unavailable"
        )
    return res.json()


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
                timeout=60,
            )
            assert (result.returncode != 0) == blocked, (action, result.returncode)
            return result.stdout.strip()

        line = {"title": "同一份私有任务 01", "description": "one draft"}
        many = {"tasks": [line, {"title": "一条有顺序的任务 02"}]}
        key = str(uuid4())
        batch = str(uuid4())
        table = "astering_task_creations"

        def count(name=table):
            return int(sql(db, "SELECT count(*) FROM public." + name))

        with new(db, files) as host:
            req, first = clients(host, ("mapper",))
            project = req("/projects", {"title": "失去回执"}, status=201)["id"]
            start = count("tasks")
            post(host, first, project, key, line, 503)
            post(host, first, project, key, many, 503)
            assert sql(db, f"SELECT to_regclass('public.{table}') IS NULL") == "t"
            assert count("tasks") == start
            post(host, first, project, None, line)
            assert count("tasks") == start + 1
        print("PASS no automatic migration or unconfirmed creation when the ledger is absent")
        migrate("up")
        migrate("up")
        assert b"0012_task_creations\tapplied" in migrate("list")
        with new(db, files) as a, new(db, files) as b:
            req, first, reader = clients(a, ("mapper", "reader"))
            _, second = clients(b, ("mapper",))
            assert req("/info")["task_creation_receipts"] is True
            spec = req("/openapi.json")
            for suffix in ("", "/bulk"):
                method = spec["paths"]["/projects/{project}/tasks" + suffix]["post"]
                assert {"409", "503"} <= set(method["responses"])
                assert any(
                    p["in"] == "header" and p["name"] == "Idempotency-Key"
                    for p in method["parameters"]
                )
            other = req("/projects", {"title": "另一项目"}, status=201)["id"]
            other_account = req("/projects", {"title": "另一账号"}, who=reader, status=201)["id"]
            post(a, None, project, key, line, 401)
            post(a, first, project, "bad-key", line, 400)
            post(a, reader, project, key, line, 403)
            assert count() == 0
            before = count("tasks")

            def concurrent(data, request):
                barrier = Barrier(8)

                def send(i):
                    barrier.wait(timeout=15)
                    return post(
                        a if i % 2 else b,
                        first if i % 2 else second,
                        project,
                        request.upper() if i % 3 else request,
                        data,
                    )

                with ThreadPoolExecutor(8) as pool:
                    return list(pool.map(send, range(8)))

            single = concurrent(line, key)
            assert all(
                t["id"] == single[0]["id"]
                and t["positions"] == single[0]["positions"]
                and t["project_id"] == project
                and t["title"] == line["title"]
                for t in single
            )
            assert count() == 1 and count("tasks") == before + 1
            single_id = single[0]["id"]
            assert single[0]["positions"]
            post(a, first, other, key, line, 409)
            post(a, first, project, key, {"tasks": [line]}, 409)
            post(a, first, project, key, {**line, "title": "不同标题"}, 409)
            post(a, reader, project, key, line, 403)
            from_other = post(a, reader, other_account, key, line)
            assert from_other["id"] != single_id
            print(
                "PASS two servers, eight concurrent single submissions, original IDs, positions, mode, content, owner and project boundaries"
            )
            failed = {"tasks": [line, {"title": ""}]}
            post(b, second, project, batch, failed, 422)
            assert count() == 2 and count("tasks") == before + 2
            bulk = concurrent(many, batch)
            ids = [t["id"] for t in bulk[0]["tasks"]]
            assert len(ids) == len(set(ids)) == 2
            for record in bulk:
                assert [t["id"] for t in record["tasks"]] == ids
                assert [t["title"] for t in record["tasks"]] == [t["title"] for t in many["tasks"]]
                assert [t["positions"] for t in record["tasks"]] == [
                    t["positions"] for t in bulk[0]["tasks"]
                ]
            assert count() == 3 and count("tasks") == before + 4
            post(a, first, project, batch, {"tasks": many["tasks"][::-1]}, 409)
            post(b, second, project, batch, line, 409)
            print(
                "PASS rolled-back bad batch, concurrent bulk ordering and unchanged membership after conflicting retries"
            )
        with new(db, files) as host:
            req, user = clients(host, ("mapper",))
            assert post(host, user, project, key, line)["id"] == single_id
            assert [r["id"] for r in post(host, user, project, batch, many)["tasks"]] == ids
            req(
                f"/tasks/{single_id}",
                [dict(op="replace", path="/title", value="此后已修改")],
                method="PATCH",
            )
            post(host, user, project, key, line, 409)
            req(f"/tasks/{ids[1]}", method="DELETE", status=(200, 204))
            remaining = count("tasks")
            post(host, user, project, batch, many, 409)
            assert count("tasks") == remaining
            print("PASS restart, edits and deleted batch member never recreated")
        migrate("rollback-additions", blocked=True)
        assert count() == 3
        sql(db, f"UPDATE {table} SET expires_at=now()-interval '1 day'")
        with new(db, files) as host:
            req, user = clients(host, ("mapper",))
            post(host, user, project, batch, many, 409)
            post(host, user, project, str(uuid4()), line)
            assert count() == 1
        sql(db, f"UPDATE {table} SET expires_at=now()-interval '1 day'")
        total = count("tasks")
        migrate("rollback-additions")
        assert sql(db, f"SELECT to_regclass('public.{table}') IS NULL") == "t"
        migrate("up")
        assert count() == 0 and count("tasks") == total
        print(
            "PASS live receipt holds downgrade, expiry sweep, rollback and re-upgrade preserve inserted tasks"
        )


if __name__ == "__main__":
    run()
