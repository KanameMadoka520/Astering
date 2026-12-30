"""Isolated readiness checks against an empty DB, explicit init and temporary drift."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

from restore import created, database, out, psql, verify_lab
from traffic_http import BIN, candidate, config, request, sql


def probe(base, expected):
    for method in ("GET", "HEAD"):
        response = request(base, "/ready", expected, method=method)
        assert not response.content
        assert "no-store" in response.headers["Cache-Control"]
    assert request(base, "/health").json()["status"] == "OK"
    assert request(base, "/api/v2/health").json()["status"] == "OK"


def eventually(base, expected):
    # The per-process cache deliberately includes negative results for up to one second.
    deadline = time.monotonic() + 3
    while request(base, "/ready", None).status_code != expected:
        assert time.monotonic() < deadline, "Readiness stayed stale"
        time.sleep(0.13)
    probe(base, expected)


def check():
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)

        def cli(*args, fail=False):
            result = subprocess.run(
                [BIN, *args], env=config(db, root), capture_output=True, timeout=35
            )
            assert (result.returncode != 0) == fail, (args[0], result.returncode)
            return result.stdout.strip()

        def relations():
            return sql(
                db,
                "SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace",
            ).strip()

        assert relations() == "0"
        assert b"healthy" in cli("healthcheck")
        with candidate(db, root) as base:
            probe(base, 503)
            assert relations() == "0"
            request(base, "/ready", 405, method="POST")
        print(
            "PASS blank schema denied, original connectivity response, no implicit initialization"
        )
        cli("migrate", "init")
        status = cli("migrate", "status")
        assert status.startswith(b"base=.81 revisions=")
        before = relations()
        ledger = sql(
            db,
            "SELECT string_agg(version||digest,',' ORDER BY version) FROM public.astering_schema_versions",
        )
        with candidate(db, root) as base:
            probe(base, 200)
            # Exercise simultaneous callers without modifying any user or service data.
            with ThreadPoolExecutor(max_workers=8) as pool:
                codes = list(pool.map(lambda _: request(base, "/ready").status_code, range(16)))
                assert codes == [200] * 16
            for table in ("sessions", "aster_notes", "astering_note_creations", "astering_compass_creations", "astering_task_creations", "astering_compass_audiences"):
                try:
                    sql(db, f"ALTER TABLE public.{table} RENAME TO inactive_test_table")
                    eventually(base, 503)
                finally:
                    sql(db, f"ALTER TABLE public.inactive_test_table RENAME TO {table}")
                eventually(base, 200)
            for journal in ("photos", "sleep", "reviews", "operations"):
                try:
                    sql(db, f"ALTER TABLE public.astering_wellness_{journal} RENAME TO inactive_test_table")
                    eventually(base, 503)
                    cli("migrate", "status", fail=True)
                finally:
                    sql(db, f"ALTER TABLE public.inactive_test_table RENAME TO astering_wellness_{journal}")
                eventually(base, 200)
            for table, trigger in (
                ("users_projects", "astering_access_direct"),
                ("team_members", "astering_access_members"),
                ("team_projects", "astering_access_teams"),
                ("projects", "astering_access_branch"),
            ):
                try:
                    sql(db, f"ALTER TABLE public.{table} DISABLE TRIGGER {trigger}")
                    eventually(base, 503)
                    cli("migrate", "status", fail=True)
                finally:
                    sql(db, f"ALTER TABLE public.{table} ENABLE TRIGGER {trigger}")
                eventually(base, 200)
            print("PASS disabled direct, membership, team and branch watches deny readiness and status")
            # Simulate another runtime version in a disposable, never populated DB.
            try:
                sql(
                    db,
                    "INSERT INTO public.astering_schema_versions (version,digest) VALUES ('9999_future','fixture')",
                )
                eventually(base, 503)
            finally:
                sql(
                    db,
                    "DELETE FROM public.astering_schema_versions WHERE version='9999_future' AND digest='fixture'",
                )
            eventually(base, 200)
        assert before == relations() and status == cli("migrate", "status")
        assert (
            sql(
                db,
                "SELECT string_agg(version||digest,',' ORDER BY version) FROM public.astering_schema_versions",
            )
            == ledger
        )
        print(
            "PASS concurrent probes, missing sessions, notes, receipts and unexpected migration recover"
        )
        try:
            sql(db, f"ALTER DATABASE {db} SET default_transaction_read_only TO on")
            with candidate(db, root) as base:
                probe(base, 503)
        finally:
            # The disposable database itself now rejects writes. Reset from
            # the administration database, scoped to this run's generated name.
            assert db in created
            out(*psql, "postgres", "-c", f"ALTER DATABASE {db} RESET default_transaction_read_only")
        with candidate(db, root) as base:
            probe(base, 200)
        print("PASS read-only database unavailable, writable restart recovered")


if __name__ == "__main__":
    check()
