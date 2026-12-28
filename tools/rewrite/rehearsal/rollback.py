"""Carry new application writes through a downgrade and forward once more.

This lab-only scenario starts fresh processes in sequence, with no external
integrations. Never use a pre-write backup as the source for the reverse copy.
"""

from contextlib import ExitStack
from pathlib import Path
import os
import sys
import tempfile
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from audit_http import audit, cli
from restore import database, dump, restore, old, new, session, write, check, transfer, verify_lab


def upgrade(db, files):
    before = audit(db, files)
    assert before["applied"] == 0
    cli(db, files, "up")
    current = audit(db, files)
    assert current["applied"] == current["available"] > 0
    assert {**before, "applied": current["applied"]} == current
    return current


def run():
    verify_lab()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="astering3-return-") as root, ExitStack() as stack:
        a, b, c = (stack.enter_context(database(k)) for k in "abc")
        work = Path(root)
        fa, fb, fc = [work / k for k in "abc"]
        fa.mkdir()
        original = work / "source.dump"
        restore(a, original, dump("reference", original))
        original.unlink()
        with old(a, fa) as base:
            previous = write(base, "before")
            check(base, [previous])
        transfer(a, fa, b, fb, work / "before.dump")
        upgrade(b, fb)

        with new(b, fb) as base:
            check(base, [previous])
            added = write(base, "after")
            check(base, [previous, added])
            owner = session(base, "mapper")
            clock = owner(
                "/time-entries",
                code=201,
                body={
                    "task_id": added[2],
                    "comment": "synthetic handover",
                    "start_time": "2026-03-08T01:30:00-05:00",
                    "end_time": "2026-03-08T03:30:00-04:00",
                },
            ).json()
            assert clock["id"] and clock["task_id"] == added[2]
            version = f"/projects/{added[1]}/versions"
            owner(version, body={"name": "after", "request_id": uuid4().hex})

        current = audit(b, fb)
        assert current["rows"]["time_entries"] > 0 and current["rows"]["project_versions"] > 0
        transfer(b, fb, c, fc, work / "after.dump")
        assert current == audit(c, fc)
        cli(c, fc, "rollback-additions")
        assert {**current, "applied": 0} == audit(c, fc)
        with old(c, fc) as base:
            check(base, [previous, added])
            archived = session(base, "mapper")(version).json()
            assert "after" in {item["name"] for item in archived["items"]}
            returned = write(base, "returned")
            check(base, [previous, added, returned])
        print(
            "PASS restored post-write state and reopened .81 with previous and new work", flush=True
        )
        again = upgrade(c, fc)
        assert again["rows"]["time_entries"] == current["rows"]["time_entries"]
        with new(c, fc) as base:
            check(base, [previous, added, returned])
            route = f"/time-entries/{clock['id']}"
            actual = session(base, "mapper")(route).json()
            for field in ("task_id", "comment", "start_time", "end_time"):
                assert actual[field] == clock[field]
            assert session(base, "visitor")(route, code=None).status_code in (403, 404)
        print(
            "PASS writes from all three epochs, private scopes, version and native time entry",
            flush=True,
        )


if __name__ == "__main__":
    run()
