"""Read-only rehearsal against a verified local .81 deployment.

There is no cutover path here. This online consistency check does not replace
quiescing writers and taking the final, independently restorable backup.
"""

import argparse
from hashlib import file_digest, sha256
import os
from pathlib import Path
import re
import resource
import stat
import subprocess as sp

from cycle import candidate, guard, rehearsal
from pack import (
    CAP,
    MAX_ENTRIES,
    MIB,
    check,
    fingerprint,
    ordinary,
    private_folder,
    read,
    require_free,
    secret,
    write_once,
)
from sandbox import ENGINE, SAFE, isolated, private_workspace, run

VERSION = "v2.7.1-aster.81"
SOURCE = "e85623b711d479b37246e5506ee29a90e5fa9dee"
DUMP_LIMIT = 128 * MIB


def pinned(name, image, *, deployment=None):
    check(
        re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}", name)
        and re.fullmatch(r"sha256:[0-9a-f]{64}", image),
        "check container identity",
    )
    fields = "{{.Id}} {{.Image}} {{.State.Running}} {{.State.StartedAt}}"
    data = run("inspect", "--type=container", "-f", fields, name).stdout.decode().split()
    check(
        len(data) == 4 and re.fullmatch(r"[0-9a-f]{64}", data[0]) and data[1:3] == [image, "true"],
        "source not running at pinned image",
    )
    if deployment:
        for label, expected in (("version", VERSION), ("revision", SOURCE)):
            field = '{{index .Config.Labels "org.opencontainers.image.' + label + '"}}'
            check(
                run("inspect", "-f", field, data[0]).stdout.decode().strip() == expected,
                "unexpected source version",
            )
        pos = (
            '{{range .Mounts}}{{if eq .Destination "/app/astering/files"}}{{.Source}}{{end}}{{end}}'
        )
        root = run("inspect", "-f", pos, data[0]).stdout.decode().strip()
        check(root == str(deployment / "files"), "unexpected source object root")
    return data


def inventory(root):
    check(root.is_dir() and root.resolve(strict=True) == root, "invalid source root")
    found = {Path("."): (True, fingerprint(root.stat()))}
    size = 0
    for item in root.rglob("*"):
        meta = item.lstat()
        directory = stat.S_ISDIR(meta.st_mode)
        check(
            meta.st_dev == found[Path(".")][1][0]
            and len(found) < MAX_ENTRIES
            and (directory or (stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1)),
            "unsupported source object",
        )
        if not directory:
            size += meta.st_size
            check(size <= CAP, "source too large for RAM workspace")
        found[item.relative_to(root)] = (directory, fingerprint(meta))
    return size, found


def copy_files(source, dest, files):
    require_free(dest.parent, sum(meta[2] for directory, meta in files.values() if not directory))
    for relative, (directory, expected) in sorted(
        files.items(), key=lambda entry: len(entry[0].parts)
    ):
        origin, target = source / relative, dest / relative
        check(
            origin.resolve(strict=True) == origin and fingerprint(origin.lstat()) == expected,
            "source tree changed before copy",
        )
        if directory:
            target.mkdir(mode=0o700)
            continue
        checksum = sha256()
        with ordinary(origin, private=False) as src, target.open("xb") as dst:
            os.fchmod(dst.fileno(), 0o600)
            while chunk := src.read(MIB):
                check(dst.tell() + len(chunk) <= expected[2], "source grew while copying")
                checksum.update(chunk)
                dst.write(chunk)
            check(dst.tell() == expected[2], "source size changed")
        with ordinary(target) as copy:
            check(checksum.digest() == file_digest(copy, "sha256").digest(), "staged file mismatch")


def limit_output():
    resource.setrlimit(resource.RLIMIT_FSIZE, (DUMP_LIMIT, DUMP_LIMIT))


def snapshot(db, role, name, path):
    check(
        re.fullmatch("[0-9a-f]{64}", db)
        and all(re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,62}", x) for x in (role, name)),
        "invalid database selector",
    )
    require_free(path.parent, DUMP_LIMIT)
    with path.open("xb") as out:
        os.fchmod(out.fileno(), 0o600)
        # No shell, SQL input, persistent copy on the server or credentials.
        cmd = [
            *ENGINE,
            "exec",
            "--env",
            "PGOPTIONS=-c default_transaction_read_only=on",
            db,
            "pg_dump",
            "--no-password",
            "--lock-wait-timeout=2000",
            "-Fc",
            "-U",
            role,
            "-d",
            name,
        ]
        proc = sp.run(
            cmd,
            stdin=sp.DEVNULL,
            stdout=out,
            stderr=sp.DEVNULL,
            env=SAFE,
            cwd="/",
            timeout=75,
            preexec_fn=limit_output,
        )
        check(
            proc.returncode == 0 and 5 < out.tell() < DUMP_LIMIT, "read-only snapshot not complete"
        )
    with ordinary(path, cap=DUMP_LIMIT) as pg:
        check(pg.read(5) == b"PGDMP", "invalid PostgreSQL export")


def collect(args):
    binary = candidate(args.profile)
    source = args.deployment
    private_folder(source)

    def verify():
        app = pinned(args.app, args.app_image, deployment=source)
        pg = pinned(args.postgres, args.postgres_image)
        check(app[0] != pg[0], "database must run in its own container")
        return app, pg

    with private_workspace() as work:
        initial = verify()
        auth = secret(read(source / ".env"))
        objects = source / "files"
        size, found = inventory(objects)
        require_free(work, size, DUMP_LIMIT + 64 * MIB)
        copy_files(objects, work / "files", found)
        snapshot(initial[1][0], args.role, args.database, work / "pg")
        check(
            initial == verify()
            and auth == secret(read(source / ".env"))
            and (size, found) == inventory(objects),
            "source changed during online collection",
        )
        write_once(work / "service", auth)
        print(
            "PASS .81 pinned service and read-only snapshot, stable files across collection",
            flush=True,
        )
        with isolated(work, binary) as database:
            rehearsal(database)
        check(initial == verify(), "source container changed during rehearsal")
        print("PASS original container and database still running at same start time", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deployment", required=True, type=Path)
    for name in ("app", "app-image", "postgres", "postgres-image", "database", "role", "profile"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    return guard(lambda: collect(args))


if __name__ == "__main__":
    raise SystemExit(main())
