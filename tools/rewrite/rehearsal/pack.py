"""Read a private .81-style backup without sourcing configuration or restoring it in place.

Only a verified PostgreSQL dump, regular file tree and the service secret may
leave this reader, always into an already private directory on tmpfs.
"""

from contextlib import contextmanager
from hashlib import sha256
import os
from pathlib import PurePosixPath
import re
import shutil
import stat
import tarfile

MIB = 1024 * 1024
CORE = {".env", "database.dump", "files.tar.gz", "image-id.txt", "version.txt", "compose.yml"}
OPTIONAL = {"compose.source.yml", "source-commit.txt", "original-proxy.conf"}
CAP = 512 * MIB
MAX_ENTRIES = 50_000


class Stop(Exception):
    """Fixed diagnostic only. No path, contents, raw subprocess errors or secrets."""


def check(ok, message):
    if not ok:
        raise Stop(message)


def fingerprint(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


@contextmanager
def ordinary(path, *, private=True, cap=CAP):
    # O_NONBLOCK also avoids hanging on an accidentally archived FIFO.
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    fd = os.open(path, flags | (os.O_NOATIME if not private and os.geteuid() == 0 else 0))
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(fd)
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "not a unique regular file")
        if private:
            check(
                info.st_uid == os.geteuid() and not info.st_mode & 0o077,
                "unsafe source permissions",
            )
        check(0 <= info.st_size <= cap, "item exceeds local limit")
        yield file
        check(
            fingerprint(info) == fingerprint(os.fstat(fd)) == fingerprint(path.lstat()),
            "backup changed during read",
        )


def read(path, cap=96 * 1024):
    with ordinary(path, cap=cap) as source:
        data = source.read(cap + 1)
        check(len(data) <= cap, "item grew past limit")
        return data


def write_once(path, data):
    with path.open("xb") as out:
        os.fchmod(out.fileno(), 0o600)
        out.write(data)


def digest(path):
    with ordinary(path) as source:
        h = sha256()
        while block := source.read(MIB):
            h.update(block)
        return h.hexdigest()


def secret(dotenv):
    # Never use the actual deployment environment for the candidate.
    values = [s for s in dotenv.splitlines() if s.startswith(b"ASTERING_SERVICE_SECRET=")]
    check(len(values) == 1, "ambiguous or missing service configuration")
    value = values[0].split(b"=", 1)[1]
    check(re.fullmatch(rb"[A-Za-z0-9_+./=-]{32,512}", value), "unsupported service secret source")
    return value


def private_folder(path):
    check(path.is_absolute() and path.resolve(strict=True) == path, "unexpected location alias")
    info = path.lstat()
    check(
        stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077,
        "backup directory must be private",
    )


def verify(folder):
    private_folder(folder)
    check(read(folder / "BACKUP-COMPLETE", 0) == b"", "missing completion marker")
    declared = {}
    manifest = read(folder / "SHA256SUMS", 4096)
    for line in manifest.decode("ascii").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  ([.A-Za-z0-9_-]+)", line)
        check(match, "invalid manifest line")
        checksum, name = match.groups()
        check(name in CORE | OPTIONAL and name not in declared, "unexpected or repeated file")
        declared[name] = checksum
    actual = {p.name for p in folder.iterdir()}
    check(
        CORE <= declared.keys()
        and actual - {"BACKUP-COMPLETE", "SHA256SUMS", "network"} == declared.keys(),
        "backup manifest incomplete",
    )
    # Proxy/WAF material is never unpacked or imported into either process.
    for name in sorted(declared):
        check(digest(folder / name) == declared[name], "backup integrity mismatch")
    version = read(folder / "version.txt", 64).strip()
    check(re.fullmatch(rb"v2\.7\.1-aster\.(80|81)", version), "unsupported baseline version")
    check(
        re.fullmatch(rb"sha256:[0-9a-f]{64}", read(folder / "image-id.txt", 80).strip()),
        "invalid image id",
    )
    if "source-commit.txt" in declared:
        check(
            re.fullmatch(rb"[0-9a-f]{40}", read(folder / "source-commit.txt", 50).strip()),
            "invalid source id",
        )
    check(len(read(folder / "compose.yml")) > 0, "missing compose configuration")
    with ordinary(folder / "database.dump") as file:
        check(file.read(5) == b"PGDMP", "unsupported database format")
    secret(read(folder / ".env"))
    return version.decode("ascii"), declared


def require_free(path, size, reserve=64 * MIB):
    check(
        0 <= size <= CAP and shutil.disk_usage(path).free >= size + reserve,
        "insufficient private workspace",
    )


def unpack(archive, work, quota=CAP):
    """Never use TarFile.extract or apply stored links, modes or ownership."""
    private_folder(work)
    check(0 < quota <= CAP and not os.path.lexists(work / "files"), "unexpected extraction target")
    count, total, seen = 0, 0, set()
    with ordinary(archive) as source, tarfile.open(fileobj=source, mode="r|gz") as stream:
        for member in stream:
            name = member.name
            key = PurePosixPath(name)
            check(
                len(name.encode("utf-8")) <= 1024
                and len(key.parts) <= 24
                and name == str(key)
                and ".." not in key.parts
                and key.parts[:1] == ("files",)
                and "\\" not in name
                and not any(ord(ch) < 32 for ch in name),
                "invalid attachment path",
            )
            check(
                len(seen) < MAX_ENTRIES and name not in seen,
                "duplicate or excessive archive entries",
            )
            seen.add(name)
            check(
                member.type in (tarfile.DIRTYPE, tarfile.REGTYPE, tarfile.AREGTYPE)
                and not member.linkname
                and not member.issparse(),
                "unsupported archive entry",
            )
            target = work.joinpath(*key.parts)
            if member.isdir():
                check(member.size == 0, "unsupported directory payload")
                target.mkdir(mode=0o700, parents=True, exist_ok=True)
                continue
            check(
                len(key.parts) > 1 and 0 <= member.size <= quota - total,
                "extraction quota exceeded",
            )
            require_free(work, member.size)
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            data = stream.extractfile(member)
            check(data is not None, "missing attachment")
            with data, target.open("xb") as out:
                os.fchmod(out.fileno(), 0o600)
                shutil.copyfileobj(data, out, length=256 * 1024)
                check(out.tell() == member.size, "incomplete attachment")
            count += 1
            total += member.size
    check((work / "files").is_dir(), "missing files directory")
    return count, total


def stage(folder, work):
    version, expected = verify(folder)
    private_folder(work)
    require_free(work, (folder / "database.dump").lstat().st_size)
    with ordinary(folder / "database.dump") as source, (work / "pg").open("xb") as dest:
        os.fchmod(dest.fileno(), 0o600)
        shutil.copyfileobj(source, dest, length=MIB)
    check(digest(work / "pg") == expected["database.dump"], "staged dump changed")
    write_once(work / "service", secret(read(folder / ".env")))
    count, size = unpack(folder / "files.tar.gz", work)
    check(verify(folder) == (version, expected), "backup changed while staging")
    return version, count, size
