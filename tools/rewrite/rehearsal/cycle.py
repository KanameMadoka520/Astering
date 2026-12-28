"""Rehearse status, audit, idempotent migration and rollback without starting the app."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import signal
import sys
import time
import traceback

from pack import Stop, check, stage
from sandbox import isolated, private_workspace

ROOT = Path(__file__).resolve().parents[3]
FORMAT = re.compile(rb"base=\.81 revisions=([0-9]+)/([0-9]+) action=([a-z-]+)")
DIAGNOSTICS = (
    (b"Incompatible schema", "baseline or ledger mismatch"),
    (b"Cannot verify the current database", "database verification failed"),
    (b"Cannot connect to PostgreSQL", "could not connect to temporary database"),
    (b"Cannot read private archive directory", "private archive is inaccessible"),
    (b"Cannot open a regular UTF-8", "configuration file could not be read"),
    (b"Rollback refused", "rollback requires outstanding state to be preserved"),
    (b"Migration failed.", "transaction not applied"),
    (b"public URL", "invalid loopback config"),
    (b"Another migration is active", "migration lock already held"),
    (b"Could not complete read-only inspection", "audit queries failed"),
)


def candidate(profile):
    check(
        re.fullmatch(r"(?:gate\d+|opt\d+|release)", profile), "a frozen local candidate is required"
    )
    binary = ROOT / "server" / "target" / profile / "astering"
    check(
        binary.resolve(strict=True) == binary
        and binary.is_file()
        and os.access(binary, os.X_OK)
        and not binary.stat().st_mode & 0o022,
        "unsafe executable",
    )
    return binary


def ok(action, result):
    if result.returncode:
        reason = next(
            (name for key, name in DIAGNOSTICS if key in result.stderr),
            "command failed in isolation",
        )
        raise Stop(action + " refused, " + reason)


def migrate(db, action, previous=None):
    result = db.command(action)
    ok(action, result)
    match = FORMAT.fullmatch(result.stdout.strip())
    check(match and match[3] == action.encode(), "unexpected migration status")
    current, available = int(match[1]), int(match[2])
    check(
        0 < available <= 100 and current == (available if action == "up" else 0),
        "unexpected schema revision",
    )
    if previous is not None:
        check(available == previous, "migration catalogue changed")
    return available


def audit(db, current, total):
    proc = db.command("audit")
    if not proc.stdout:
        ok("audit", proc)
    payload = json.loads(proc.stdout)
    check(
        payload["format"] == 1
        and payload["base"] == ".81"
        and payload["applied"] == current
        and payload["available"] == total
        and len(payload["rows"]) == 68
        and payload["sequences"] == 52,
        "unexpected audit coverage",
    )
    # Only emit aggregate failure categories. All checksums, identifiers, private
    # table and archive counts are compared in memory and disappear at exit.
    if payload["clean"] is not True:
        causes = []
        if payload["damaged_versions"]:
            causes.append("version references")
        if payload["originals"]["unreadable"]:
            causes.append("unreadable originals")
        causes += [
            "archive " + name
            for name in ("unfinished", "unknown_owner", "unreadable", "missing_images")
            if payload["private"][name]
        ]
        for name, value in payload["findings"].items():
            if value and re.fullmatch(r"[a-z0-9_]{2,64}", name):
                causes.append("database " + name)
        raise Stop("audit incomplete, " + ", ".join(causes or ["unknown issue"]))
    ok("audit", proc)
    for value in (
        payload["records_sha256"],
        payload["sequences_sha256"],
        payload["originals"]["manifest_sha256"],
    ):
        check(isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value), "missing digest")
    del payload["applied"]
    return payload


def structure(db):
    ddl = db.execute(
        "pg_dump",
        "--schema-only",
        "--no-owner",
        "--no-privileges",
        "-U",
        "rehearsal",
        "-d",
        "rehearsal",
    ).stdout
    check(len(ddl) > 1024, "incomplete DDL")
    # PG18 uses a different random psql restriction marker in every dump.
    return sha256(re.sub(rb"^\\(?:un)?restrict [A-Za-z0-9]+\r?$", b"", ddl, flags=re.M)).digest()


def simulate_capacity(db):
    # Synthetic DB only. Never fill a host filesystem, PGDATA or shared volume.
    scratch = db.execute("stat", "-f", "-c", "%T %b %S", "/tmp").stdout.split()
    check(
        len(scratch) == 3
        and scratch[0] == b"tmpfs"
        and int(scratch[1]) * int(scratch[2]) == 32 * 1024 * 1024,
        "expected dedicated capped scratch volume",
    )
    db.execute("mkdir", "-m", "700", "/tmp/limited")
    db.sql(b"CREATE TABLESPACE limited OWNER rehearsal LOCATION '/tmp/limited';", root=True)
    db.sql(b"ALTER ROLE rehearsal SET default_tablespace=limited;", root=True)
    try:
        # Fill just the 32 MiB transient mount and confirm the actual ENOSPC path.
        filled = db.execute(
            "dd", "if=/dev/zero", "of=/tmp/padding", "bs=65536", "count=513", expect=False
        )
        check(
            filled.returncode != 0
            and b"No space left on device" in filled.stderr
            and db.sql(b"SHOW default_tablespace;") == b"limited",
            "missing synthetic storage failure",
        )
        refused = db.command("up")
        check(
            refused.returncode == 1 and b"Migration failed." in refused.stderr,
            "expected tablespace refusal not seen",
        )
    finally:
        db.execute("rm", "/tmp/padding")
        db.sql(b"ALTER ROLE rehearsal RESET default_tablespace;", root=True)
        db.sql(b"DROP TABLESPACE limited;", root=True)


def rehearsal(db, *, synthetic=False):
    versions = migrate(db, "status")
    before = audit(db, 0, versions)
    schema = structure(db)
    if synthetic:
        check(
            before["private"]["conversations"] > 0
            and before["originals"]["checked"] > 0
            and before["rows"]["project_versions"] > 0,
            "missing synthetic comparison data",
        )
        # A controlled server-side refusal must not advance any revision.
        db.sql(b"ALTER ROLE rehearsal SET default_transaction_read_only=on;", root=True)
        try:
            refused = db.command("up")
            check(
                refused.returncode == 1 and b"Migration failed." in refused.stderr,
                "expected write refusal not seen",
            )
        finally:
            db.sql(b"ALTER ROLE rehearsal RESET default_transaction_read_only;", root=True)
        migrate(db, "status", versions)
        check(
            before == audit(db, 0, versions) and schema == structure(db),
            "failed upgrade was not atomic",
        )
        print("PASS read-only failure leaves rows, sequences, files and DDL intact", flush=True)
        simulate_capacity(db)
        migrate(db, "status", versions)
        check(
            before == audit(db, 0, versions) and schema == structure(db),
            "capacity failure not atomic",
        )
        print(
            "PASS exhausted temporary tablespace leaves original schema and data intact", flush=True
        )
    migrate(db, "up", versions)
    check(before == audit(db, versions, versions), "data divergence after upgrading")
    upgraded = structure(db)
    migrate(db, "up", versions)
    check(
        before == audit(db, versions, versions) and upgraded == structure(db),
        "upgrade did not converge",
    )
    print(
        "PASS",
        versions,
        "upgrades twice with all baseline records, files, versions and archive",
        flush=True,
    )
    migrate(db, "rollback-additions", versions)
    migrate(db, "status", versions)
    check(before == audit(db, 0, versions) and schema == structure(db), "rollback mismatch")
    print(
        "PASS restored original revision, full normalized DDL, 68 tables and 52 sequences",
        flush=True,
    )


def cycle(folder, binary, *, synthetic=False):
    with private_workspace() as work:
        version, _, _ = stage(folder, work)
        print("PASS", version, "sealed package and bounded attachment staging", flush=True)
        with isolated(work, binary) as db:
            print("PASS no-network private PostgreSQL restore using non-superuser role", flush=True)
            rehearsal(db, synthetic=synthetic)


def interrupted(*_):
    raise Stop("operator interrupted")


def guard(task):
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    started = time.monotonic()
    try:
        task()
    except Stop as error:
        print("STOP", error, file=sys.stderr)
        return 1
    except Exception as error:
        # Never pass subprocess command, database output, filenames or configuration to logs.
        locations = [
            str(x.lineno)
            for x in traceback.extract_tb(error.__traceback__)
            if Path(x.filename).resolve().is_relative_to(ROOT / "tools/rewrite")
        ]
        print("STOP", type(error).__name__, ",".join(locations), file=sys.stderr)
        return 1
    print(
        "PASS temporary workspace and containers removed", round(time.monotonic() - started, 2), "s"
    )
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backup", required=True, type=Path)
    parser.add_argument("--profile", required=True)
    args = parser.parse_args()
    return guard(lambda: cycle(args.backup, candidate(args.profile)))


if __name__ == "__main__":
    raise SystemExit(main())
