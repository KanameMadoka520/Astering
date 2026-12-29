"""Only private test books. Both server processes have scheduling disabled."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
from tempfile import TemporaryDirectory
from threading import Barrier
from uuid import uuid4

import requests

from automation_contract import BASE, SPEC
from restore import database, dump, new, old, restore, verify_lab
from roundtrip import clients


def create(address, client, key, spec, expected=201):
    with requests.Session() as session:
        session.trust_env = False
        session.headers["Authorization"] = client.headers["Authorization"]
        session.headers["Idempotency-Key"] = key
        response = session.post(address + "/v2" + BASE, json=spec, timeout=20)
    assert response.status_code == expected, (expected, response.status_code)
    if expected == 409:
        assert response.json()["detail"] == "automation_creation_changed"
    return response.json()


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
        key = str(uuid4())
        removed = str(uuid4())
        with new(db, files) as a, new(db, files) as b:
            req, first, peer = clients(a, ("mapper", "reader"))
            _, second = clients(b, ("mapper",))
            assert req("/info")["automation_creation_receipts"] is True
            method = req("/openapi.json")["paths"][BASE]["post"]
            assert any(
                r["in"] == "header" and r["name"] == "Idempotency-Key" for r in method["parameters"]
            )
            assert req(BASE)["total"] == 0
            create(a, first, "not-a-key", SPEC, 422)
            assert req(BASE)["total"] == 0
            barrier = Barrier(8)

            def contend(i):
                barrier.wait(timeout=15)
                return create(
                    a if i % 2 else b,
                    first if i % 2 else second,
                    key if i % 3 else key.upper(),
                    SPEC,
                )

            with ThreadPoolExecutor(8) as pool:
                plans = list(pool.map(contend, range(8)))
            marker = plans[0]["id"]
            assert all(p["id"] == marker and p["revision"] == 1 for p in plans)
            assert req(BASE)["total"] == 1
            assert req(BASE + "/" + marker + "/runs")["total"] == 0
            assert req(BASE, who=peer)["total"] == 0
            create(a, first, key, dict(SPEC, prompt="Changed"), 409)
            create(a, first, key, dict(SPEC, enabled=True), 409)
            other = create(a, peer, key, SPEC)
            assert other["id"] != marker
            assert req(BASE)["total"] == 1
            tombstone = create(b, second, removed, SPEC)
            req(
                BASE + "/" + tombstone["id"],
                {"expected_revision": 1},
                method="DELETE",
                status=(200, 204),
            )
            create(a, first, removed, SPEC, 409)
            assert req(BASE)["total"] == 1
            print(
                "PASS concurrent creation across processes, actor binding, original prompt and schedule, removal hold"
            )
        with new(db, files) as host:
            req, user = clients(host, ("mapper",))
            assert create(host, user, key, SPEC)["id"] == marker
            create(host, user, removed, SPEC, 409)
            path = BASE + "/" + marker
            result = req(path, dict(SPEC, expected_revision=1, title="Edited"), method="PUT")
            assert result["revision"] == 2
            create(host, user, key, SPEC, 409)
            assert req(path + "/runs")["total"] == 0
            assert req(BASE)["total"] == 1
            print("PASS restart and changed plan denied without starting a schedule")
        # No writes from a legacy client while testing the private book shape.
        with old(db, files) as host:
            req, _, peer = clients(host, ("mapper", "reader"))
            own = req(BASE)
            assert own["total"] == 1 and own["items"][0]["id"] == marker
            assert req(BASE, who=peer)["items"][0]["id"] == other["id"]
            assert not ({"creations", "request_id"} & own["items"][0].keys())
            print("PASS original .81 list reads encrypted books independently")
        with new(db, files) as host:
            req, user = clients(host, ("mapper",))
            create(host, user, key, SPEC, 409)
            create(host, user, removed, SPEC, 409)
            assert req(BASE)["total"] == 1
            print("PASS confirmation index survives read-only .81 transition")


if __name__ == "__main__":
    run()
