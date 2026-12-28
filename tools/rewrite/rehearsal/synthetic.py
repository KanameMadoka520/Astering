"""Create a disposable synthetic .81 package through the historical application."""

import os
from pathlib import Path
import subprocess as sp
import sys
import tarfile
from tempfile import TemporaryDirectory
from uuid import uuid4

from cycle import candidate, cycle, guard
from pack import check, digest, write_once
from sandbox import private_workspace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from restore import ROOT, database, dump, old, out, psql, restore, session, verify_lab, write


def seal(folder):
    lines = sorted(digest(p) + "  " + p.name + "\n" for p in folder.iterdir())
    write_once(folder / "SHA256SUMS", "".join(lines).encode("ascii"))
    write_once(folder / "BACKUP-COMPLETE", b"")


def fixture(work):
    folder = work / "package"
    folder.mkdir()
    with database("b") as db, TemporaryDirectory(dir=work, prefix="astering-test-") as home:
        seed, files = work / "seed", Path(home) / "files"
        restore(db, seed, dump("reference", seed))
        seed.unlink()
        owner = int(out(*psql, db, "-c", "SELECT id FROM users WHERE username='mapper'"))
        check(owner > 0, "missing lab account")
        sp.run(
            [ROOT / "server/target/conversations-oracle", files, "rehearsal", str(owner)],
            check=True,
            env={"TMPDIR": str(work), "LAB_SECRET": os.environ["LAB_SECRET"]},
            capture_output=True,
        )
        with old(db, files) as base:
            row = write(base, "private-rehearsal")
            session(base, "mapper")(
                f"/projects/{row[1]}/versions",
                body={"name": "private-rehearsal", "request_id": uuid4().hex},
            )
        dump(db, folder / "database.dump")
        with tarfile.open(folder / "files.tar.gz", mode="x:gz") as archive:
            archive.add(files, arcname="files")
    write_once(
        folder / ".env", b"ASTERING_SERVICE_SECRET=" + os.environ["LAB_SECRET"].encode() + b"\n"
    )
    write_once(folder / "image-id.txt", b"sha256:" + b"0" * 64 + b"\n")
    write_once(folder / "version.txt", b"v2.7.1-aster.81\n")
    write_once(folder / "compose.yml", b"# isolated fixture\n")
    seal(folder)
    return folder


def test():
    verify_lab()
    binary = candidate(os.environ["ASTERING_TEST_PROFILE"])
    with private_workspace() as work:
        cycle(fixture(work), binary, synthetic=True)


if __name__ == "__main__":
    raise SystemExit(guard(test))
