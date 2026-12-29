"""Loopback-only, resource-limited PostgreSQL and CLI for one migration rehearsal."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import subprocess as sp
import tempfile
import time

from pack import MIB, Stop, check, ordinary, require_free, write_once

# Content IDs, never mutable release tags. All images must be local.
POSTGRES = "sha256:4ea77c7055dec6a632156aa2cd9f1abaaedeba5f812f104f4e9e1ac37363469b"
RUNTIME = "sha256:ac691f9b72694b98a9f073f25af9e8d1ae88599fd0fd1cd0162906e73ff7c2e6"
# Deliberately do not inherit client contexts, proxies, or API tokens.
ENGINE = ["/usr/bin/docker", "--host=unix:///var/run/docker.sock"]
SAFE = {"PATH": "/usr/bin:/bin", "HOME": "/nonexistent", "LC_ALL": "C"}
BOUNDS = [
    "--pull=never",
    "--log-driver=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--no-healthcheck",
    "--read-only",
    "--cpus=1.5",
    "--pids-limit=64",
    "--ulimit=core=0:0",
    "--ulimit=nofile=2048:2048",
    "--tmpfs=/tmp:nosuid,nodev,noexec,size=32m,mode=1777",
]
DB_USER = 70
APP_USER = 10001


def run(*args, stdin=sp.DEVNULL, data=None, expect=True, timeout=120):
    result = sp.run(
        [*ENGINE, *args],
        input=data,
        stdin=stdin if data is None else None,
        capture_output=True,
        timeout=timeout,
        env=SAFE,
        cwd="/",
        check=False,
    )
    if expect and result.returncode:
        # Docker/psql may print paths, SQL values, etc. Do not retain or relay them.
        raise Stop("local " + args[0] + " failed")
    return result


@contextmanager
def private_workspace():
    check(os.geteuid() == 0, "private local operator account required")
    check(not Path("/proc/swaps").read_text().splitlines()[1:], "use a host without swap")
    mount = [
        line.split()[2]
        for line in Path("/proc/mounts").read_text().splitlines()
        if line.split()[1] == "/dev/shm"
    ]
    check(mount == ["tmpfs"], "RAM-backed scratch area required")
    available = int(
        re.search(r"^MemAvailable:\s+(\d+) kB", Path("/proc/meminfo").read_text(), re.M)[1]
    )
    check(available >= 3 * 1024 * 1024, "insufficient available RAM")
    require_free(Path("/dev/shm"), 512 * MIB, 128 * MIB)
    for image in (POSTGRES, RUNTIME):
        check(
            run("image", "inspect", "-f", "{{.Id}}", image).stdout.decode().strip() == image,
            "pinned runtime missing",
        )
    with tempfile.TemporaryDirectory(dir="/dev/shm", prefix="astering-isolated-") as target:
        yield Path(target)


def grant_read(path, uid):
    check(not path.is_symlink() and (path.is_dir() or path.is_file()), "unsafe staged file")
    os.chmod(path, 0o500 if path.is_dir() else 0o400, follow_symlinks=False)
    os.chown(path, uid, uid, follow_symlinks=False)


def bind(path, target):
    check(
        path.is_absolute() and path.resolve(strict=True) == path and "," not in str(path),
        "invalid mount source",
    )
    return f"--mount=type=bind,src={path},dst={target},readonly,bind-recursive=disabled"


@contextmanager
def container(work, name, arguments, *, background=False):
    # cidfile binds cleanup to a container created by this invocation, even on timeout.
    suffix = secrets.token_hex(10)
    path = work / ("id-" + suffix)
    label = "io.astering.disposable=" + suffix
    try:
        result = run(
            "run",
            *BOUNDS,
            "--label",
            label,
            "--cidfile",
            str(path),
            "--name",
            "a3-cycle-" + name + "-" + suffix,
            *(["--detach"] if background else []),
            *arguments,
            timeout=210,
            expect=False,
        )
        check(path.exists(), "isolated process not created")
        ident = path.read_text().strip()
        check(re.fullmatch(r"[a-f0-9]{64}", ident), "invalid container id")
        check(result.returncode not in (125, 126, 127, 137), "isolated process could not run")
        yield ident, result
    finally:
        if path.is_file():
            ident = path.read_text().strip()
            if re.fullmatch(r"[a-f0-9]{64}", ident):
                row = run(
                    "inspect", "-f", '{{index .Config.Labels "io.astering.disposable"}}', ident
                )
                check(row.stdout.decode().strip() == suffix, "unexpected container identity")
                run("rm", "-f", "-v", ident)


class Isolated:
    def __init__(self, work, database, binary):
        self.work = work
        self.db = database
        self.binary = binary

    def execute(self, *args, **kw):
        return run("exec", "-i", "--user", "70:70", self.db, *args, **kw)

    def sql(self, stmt, *, root=False):
        user, db = ("postgres", "postgres") if root else ("rehearsal", "rehearsal")
        return self.execute(
            "psql", "-X", "-U", user, "-d", db, "-qAt", "-v", "ON_ERROR_STOP=1", data=stmt
        ).stdout.strip()

    def restore(self):
        with ordinary(self.work / "pg") as pg:
            result = self.execute(
                "pg_restore",
                "-U",
                "rehearsal",
                "-d",
                "rehearsal",
                "--no-owner",
                "--no-acl",
                "--exit-on-error",
                "--single-transaction",
                stdin=pg,
                expect=False,
            )
        check(not result.returncode, "database restore failed in disposable instance")
        check(
            self.sql(b"SELECT current_database(),current_user,current_setting('is_superuser');")
            == b"rehearsal|rehearsal|off",
            "incorrect migration role",
        )
        # Restore statistics before the first audit or browser request.
        # This process is connected to its own disposable clone only.
        self.sql(b"ANALYZE;")

    def command(self, action):
        check(
            action in {"audit", "status", "up", "rollback-additions"}, "maintenance action required"
        )
        args = [
            "--network=container:" + self.db,
            "--user=10001:10001",
            "--memory=768m",
            "--entrypoint=/rehearsal-cli",
            bind(self.binary, "/rehearsal-cli"),
            bind(self.work / "service", "/service-source"),
            bind(self.work / "credential", "/db-source"),
            bind(self.work / "files", "/staged-files"),
            "-e",
            "ASTERING_DATABASE_USER=rehearsal",
            "-e",
            "ASTERING_DATABASE_DATABASE=rehearsal",
            "-e",
            "ASTERING_DATABASE_HOST=127.0.0.1:5432",
            "-e",
            "ASTERING_DATABASE_SSLMODE=disable",
            "-e",
            "ASTERING_DATABASE_PASSWORD_FILE=/db-source",
            "-e",
            "ASTERING_SERVICE_SECRET_FILE=/service-source",
            "-e",
            "ASTERING_SERVICE_PUBLICURL=http://127.0.0.1:3456/",
            "-e",
            "ASTERING_FILES_BASEPATH=/staged-files",
            "-e",
            "ASTERING_MODULES=none",
            "-e",
            "ASTERING_AUDIT_ENABLED=false",
            "-e",
            "TOKIO_WORKER_THREADS=2",
            RUNTIME,
            "migrate",
            action,
        ]
        with container(self.work, "cli", args) as (_, result):
            return result


@contextmanager
def isolated(work, binary):
    grant_read(work / "service", APP_USER)
    for p in (work / "files").rglob("*"):
        grant_read(p, APP_USER)
    grant_read(work / "files", APP_USER)
    password = secrets.token_hex(32).encode()
    write_once(work / "credential", password)
    grant_read(work / "credential", APP_USER)
    write_once(work / "local", secrets.token_hex(32).encode())
    grant_read(work / "local", DB_USER)
    args = [
        "--network=none",
        "--user=70:70",
        "--memory=1536m",
        "--shm-size=64m",
        "--tmpfs=/var/lib/postgresql:rw,nodev,noexec,nosuid,size=1024m,mode=0700,uid=70,gid=70",
        "--tmpfs=/var/run/postgresql:rw,nodev,noexec,nosuid,size=8m,mode=0700,uid=70,gid=70",
        bind(work / "local", "/bootstrap"),
        "-e",
        "POSTGRES_PASSWORD_FILE=/bootstrap",
        "-e",
        "POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=trust -E UTF8",
        POSTGRES,
        "-c",
        "listen_addresses=127.0.0.1",
        "-c",
        "max_connections=16",
        "-c",
        "log_statement=none",
        "-c",
        "shared_buffers=48MB",
        "-c",
        "max_wal_size=256MB",
        "-c",
        "min_wal_size=64MB",
    ]
    with container(work, "db", args, background=True) as (ident, result):
        check(result.returncode == 0, "could not start isolated database")
        network = json.loads(run("inspect", "-f", "{{json .HostConfig}}", ident).stdout)
        check(
            network["NetworkMode"] == "none"
            and not network["PortBindings"]
            and network["ReadonlyRootfs"]
            and network["LogConfig"]["Type"] == "none",
            "unexpected private database boundary",
        )
        db = Isolated(work, ident, binary)
        deadline = time.monotonic() + 55
        while db.execute(
            "pg_isready", "-h", "127.0.0.1", "-U", "postgres", expect=False
        ).returncode:
            check(time.monotonic() < deadline, "database initialization timeout")
            state = run("inspect", "-f", "{{.State.Status}}", ident).stdout.strip()
            check(state == b"running", "database exited during initialization")
            time.sleep(0.45)
        db.sql(
            b"CREATE ROLE rehearsal NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION "
            b"LOGIN PASSWORD '" + password + b"';\nCREATE DATABASE rehearsal OWNER rehearsal;",
            root=True,
        )
        db.restore()
        yield db
