"""Verify the released HTTP binary's provider boundaries in a loopback-only lab.

No positive SDK credit is assigned by this exercise. Fixed upstream URLs are
never fetched. The only imported data is the lab's synthetic .81 fixture.
"""

import csv
import hashlib
import os
from pathlib import Path
import re
import secrets
import sys
from tempfile import TemporaryDirectory

from restore import ROOT, candidate_binary, dump, verify_lab

sys.path.insert(0, str(ROOT / "tools/rewrite/rehearsal"))
from sandbox import APP_USER, POSTGRES, bind, container, isolated, run


PYTHON = "sha256:f4a31709c79ea38eafccf1234211e87d36625b5f9752d3df28319b43b48c0f23"
CLIENT = ROOT / "tools/rewrite/providers/probe.py"
TABLES = (
    "projects",
    "tasks",
    "task_comments",
    "task_attachments",
    "aster_notes",
    "files",
    "drive_files",
    "unsplash_photos",
    "migration_status",
    "ai_connection_shares",
)
EXPECTED = {
    23: {400, 401, 409},
    46: {401, 422},
    61: {404, 422},
    62: {400},
    65: {401, 422},
    66: {401, 422},
    67: {401, 422},
    115: {400, 412},
    117: {400, 401, 412},
    122: {400, 412},
    125: {400, 412},
    167: {403, 412, 422},
}


def snapshot(db):
    # Refusals must leave existing rows alone too, not just keep the count.
    return db.sql(
        (
            "SELECT "
            + ", ".join(
                f"(SELECT row(count(*),sum(xmin::text::bigint)) FROM {name})" for name in TABLES
            )
        ).encode()
    )


def probe(ident, phase, observed):
    out = run(
        "exec",
        "--user",
        f"{APP_USER}:{APP_USER}",
        ident,
        "/usr/local/bin/python3",
        "-IBu",
        "/probe.py",
        phase,
        expect=False,
        timeout=100,
    )
    # Exclude raw Docker diagnostics, requests, bodies, credentials and URLs.
    for line in out.stdout.decode().splitlines():
        event = re.fullmatch(r"RESULT (GET|PUT|POST) (/[a-z/{}-]+) (4[0-9]{2})", line)
        if event:
            method, template, code = event.groups()
            observed.setdefault((method, template), set()).add(int(code))
        if re.fullmatch(r"(?:CHECK|STOP) [a-zA-Z0-9 ,_-]{1,140}", line):
            print(line)
    assert out.returncode == 0 and out.stdout.endswith(b"CHECK phase complete\n"), phase


def report(observed):
    with (ROOT / "docs/rewrite/PARITY.csv").open(encoding="utf-8-sig", newline="") as stream:
        routes = {
            int(row[0][-3:]): (row[2], row[3])
            for row in csv.reader(stream)
            if row[0].startswith("SDK-")
        }
    assert set(observed) == {routes[n] for n in EXPECTED}
    for n, expected in EXPECTED.items():
        method, template = routes[n]
        codes = observed[(method, template)]
        assert codes == expected, n
        print(f"BOUNDARY SDK-{n:03}", method, template, *sorted(codes))
    print(
        "PASS",
        len(observed),
        "SDK refusal boundaries on unmodified binary, 0 successful upstream calls",
    )


def exercise(work, binary):
    observed = {}
    (work / "files").mkdir()
    (work / "service").write_bytes(secrets.token_hex(32).encode())
    dump("reference", work / "pg")
    # Only the disposable PostgreSQL instance's network namespace is shared.
    # The driver is mounted as one script. No service roots, host certificates,
    # runtime configuration or existing file stores are visible to the client.
    with isolated(work, binary) as db:
        args = [
            "--network=container:" + db.db,
            "--memory=768m",
            f"--user={APP_USER}:{APP_USER}",
            "--tmpfs=/work:rw,nodev,noexec,nosuid,size=64m,mode=0700,uid=10001,gid=10001",
            "--workdir=/work",
            "--entrypoint=/bin/sleep",
            bind(binary, "/astering"),
            bind(CLIENT, "/probe.py"),
            bind(work / "credential", "/db-source"),
            bind(work / "service", "/service-source"),
            PYTHON,
            "360",
        ]
        with container(work, "provider", args, background=True) as (ident, result):
            assert result.returncode == 0
            probe(ident, "prepare", observed)
            clean = snapshot(db)
            probe(ident, "local", observed)
            assert snapshot(db) == clean
            print(
                "CHECK local refusals left imports, attachments, photos, notes and tasks unchanged"
            )
            # The normal availability check stops a valid single-use state
            # before token exchange. This row can only exist in the new lab DB.
            claim = db.sql(b"""
                INSERT INTO migration_status(user_id,migrator_name,started_at,active_user_id,heartbeat_at)
                SELECT id,'csv',clock_timestamp(),id,clock_timestamp() FROM users WHERE username='providerfirst'
                RETURNING id""")
            assert re.fullmatch(rb"[1-9][0-9]*", claim)
            busy = snapshot(db)
            probe(ident, "busy", observed)
            assert snapshot(db) == busy
            assert (
                db.sql(
                    b"DELETE FROM migration_status WHERE id="
                    + claim
                    + b" AND migrator_name='csv' AND active_user_id=user_id RETURNING id"
                )
                == claim
            )
            assert snapshot(db) == clean
            print("CHECK busy claim unchanged, no new imports, exact synthetic claim removed")
    return observed


def main():
    os.umask(0o077)
    verify_lab()
    binary = candidate_binary()
    assert binary.resolve(strict=True) == binary and os.access(binary, os.X_OK)
    assert re.fullmatch(r"gate[0-9]+", binary.parent.name)
    assert os.geteuid() == 0 and not Path("/proc/swaps").read_text().splitlines()[1:]
    assert any(
        line.split()[1:3] == ["/dev/shm", "tmpfs"]
        for line in Path("/proc/mounts").read_text().splitlines()
    )
    assert (
        int(re.search(r"^MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text(), re.M)[1])
        >= 3 * 1024**2
    )
    for image in (PYTHON, POSTGRES):
        assert run("image", "inspect", "-f", "{{.Id}}", image).stdout.decode().strip() == image
    with binary.open("rb") as app:
        print("HTTP binary", binary.parent.name, hashlib.file_digest(app, "sha256").hexdigest())
    with TemporaryDirectory(dir="/dev/shm", prefix="provider-boundary-") as target:
        observed = exercise(Path(target), binary)
    report(observed)


if __name__ == "__main__":
    main()
