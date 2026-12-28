"""Fast local archive checks with small synthetic files only. Docker is not used."""

from io import BytesIO
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from snapshot import inventory, copy_files, pinned, snapshot
from pack import secret, Stop, digest, stage, unpack, verify, write_once


class Package(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.work = self.root / "stage"
        self.worker = self.root / "private"
        self.work.mkdir(mode=0o700)
        self.worker.mkdir(mode=0o700)
        self.archive = self.worker / "files.tar.gz"
        self.files("files/one", "files/pictures/two")
        for path, body in {
            ".env": b"ASTERING_SERVICE_SECRET=" + b"x" * 48 + b"\n",
            "image-id.txt": b"sha256:" + b"0" * 64,
            "version.txt": b"v2.7.1-aster.81",
            "compose.yml": b"services: {}\n",
            "database.dump": b"PGDMP-synthetic",
        }.items():
            write_once(self.worker / path, body)
        self.manifest = self.worker / "SHA256SUMS"
        write_once(
            self.manifest,
            "".join(digest(p) + "  " + p.name + "\n" for p in self.worker.iterdir()).encode(),
        )
        write_once(self.worker / "BACKUP-COMPLETE", b"")

    def files(self, *names, kind=tarfile.REGTYPE):
        with tarfile.open(self.archive, "w:gz") as tf:
            for name in names:
                row = tarfile.TarInfo(name)
                row.type = kind
                row.mode = 0o777
                if row.isreg():
                    row.size = 5
                else:
                    row.linkname = "/tmp"
                tf.addfile(row, BytesIO(b"valid"))
        self.archive.chmod(0o600)

    def test_roundtrip(self):
        self.assertEqual(stage(self.worker, self.work), ("v2.7.1-aster.81", 2, 10))
        self.assertEqual((self.work / "files/pictures/two").read_bytes(), b"valid")
        self.assertEqual((self.work / "files/one").stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.work / "service").stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.work / "service").read_bytes(), b"x" * 48)
        self.assertEqual({p.name for p in self.work.iterdir()}, {"pg", "files", "service"})

    def test_truncated_dump(self):
        (self.worker / "database.dump").write_bytes(b"PGDMP")
        with self.assertRaisesRegex(Stop, "integrity"):
            stage(self.worker, self.work)
        self.assertFalse(any(self.work.iterdir()))

    def test_incomplete(self):
        (self.worker / "BACKUP-COMPLETE").unlink()
        with self.assertRaises(OSError):
            verify(self.worker)

    def test_no_disk(self):
        with patch("pack.shutil.disk_usage") as usage:
            usage.return_value.free = 0
            with self.assertRaisesRegex(Stop, "insufficient"):
                stage(self.worker, self.work)
        self.assertFalse(any(self.work.iterdir()))

    def test_permissions(self):
        (self.worker / ".env").chmod(0o644)
        with self.assertRaisesRegex(Stop, "permissions"):
            verify(self.worker)

    def test_omitted_file(self):
        self.manifest.write_bytes(
            b"".join(
                line
                for line in self.manifest.read_bytes().splitlines(True)
                if not line.endswith(b"  .env\n")
            )
        )
        with self.assertRaisesRegex(Stop, "incomplete"):
            verify(self.worker)

    def test_alias_or_link(self):
        os.link(self.worker / ".env", self.root / "duplicate")
        with self.assertRaisesRegex(Stop, "regular"):
            verify(self.worker)
        (self.worker / ".env").unlink()
        (self.worker / ".env").symlink_to(self.root / "duplicate")
        with self.assertRaises(OSError):
            verify(self.worker)

    def test_bad_tar_entries(self):
        for name in (
            "../escape",
            "files/../escape",
            "/files/x",
            "./files/a",
            "files//foo",
            "files/x\\name",
            "other",
        ):
            with self.subTest(name=name):
                self.files(name)
                with self.assertRaises(Stop):
                    unpack(self.archive, self.work)
        for k in (tarfile.LNKTYPE, tarfile.SYMTYPE, tarfile.FIFOTYPE, tarfile.CHRTYPE):
            with self.subTest(kind=k):
                self.files("files/x", kind=k)
                with self.assertRaises(Stop):
                    unpack(self.archive, self.work)
        self.assertFalse(any(self.work.iterdir()))

    def test_extraction_limit(self):
        with self.assertRaisesRegex(Stop, "quota"):
            unpack(self.archive, self.work, quota=4)
        self.assertFalse(any(self.work.iterdir()))

    def test_duplicate_names(self):
        self.files("files/file", "files/file")
        with self.assertRaisesRegex(Stop, "duplicate"):
            unpack(self.archive, self.work)

    def test_existing_link(self):
        (self.work / "files").symlink_to(self.root / "missing")
        with self.assertRaisesRegex(Stop, "unexpected"):
            unpack(self.archive, self.work)

    def test_config_accepted_once_without_expanding(self):
        pair = b"ASTERING_SERVICE_SECRET=" + b"1" * 40
        self.assertEqual(secret(b"OTHER=$(not-read)\n" + pair), b"1" * 40)
        for ambiguous in (b"", pair + b"\n" + pair, pair + b"$(test)", b"#" + pair):
            with self.assertRaises(Stop):
                secret(ambiguous)

    def test_online_copy(self):
        source = self.root / "source"
        (source / "notes").mkdir(parents=True)
        (source / "notes" / "blank").write_bytes(b"")
        (source / "photo").write_bytes(b"example")
        size, rows = inventory(source)
        self.assertEqual(size, 7)
        copy_files(source, self.work / "files", rows)
        self.assertEqual(inventory(source), (size, rows))
        self.assertEqual((self.work / "files" / "photo").read_bytes(), b"example")
        self.assertEqual((self.work / "files" / "photo").stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.work / "files" / "notes" / "blank").read_bytes(), b"")

    def test_online_change_is_rejected(self):
        source = self.root / "source"
        source.mkdir()
        (source / "photo").write_bytes(b"example")
        _, rows = inventory(source)
        (source / "photo").write_bytes(b"change")
        with self.assertRaisesRegex(Stop, "changed"):
            copy_files(source, self.work / "files", rows)
        self.assertFalse((self.work / "files" / "photo").exists())

    def test_reject_aliased_objects(self):
        source = self.root / "source"
        source.mkdir()
        for kind in ("hard", "symbolic", "fifo"):
            target = source / "photo"
            if kind == "hard":
                target.hardlink_to(self.archive)
            if kind == "symbolic":
                target.symlink_to(self.archive)
            if kind == "fifo":
                os.mkfifo(target)
            with self.assertRaises(Stop):
                inventory(source)
            target.unlink()

    def test_no_database_commands_with_invalid_source(self):
        with patch("snapshot.run") as docker, patch("snapshot.sp.run") as command:
            with self.assertRaises(Stop):
                pinned("--", "sha256:" + "a" * 64)
            with self.assertRaises(Stop):
                snapshot("a" * 64, "invalid db", "db", self.work / "pg")
            self.assertFalse((self.work / "pg").exists())
            docker.assert_not_called()
            command.assert_not_called()

    def test_dump_only_uses_bounded_readonly_command(self):
        def dump(command, **kw):
            self.assertIn("PGOPTIONS=-c default_transaction_read_only=on", command)
            self.assertIn("--no-password", command)
            self.assertIn("--lock-wait-timeout=2000", command)
            self.assertEqual(command[-4:], ["-U", "reader", "-d", "example"])
            self.assertNotIn("shell", kw)
            self.assertLessEqual(kw["timeout"], 75)
            self.assertTrue(callable(kw["preexec_fn"]))
            kw["stdout"].write(b"PGDMP-test")
            return type("Exit", (), {"returncode": 0})

        with patch("snapshot.sp.run", side_effect=dump):
            snapshot("b" * 64, "reader", "example", self.work / "pg")
        self.assertEqual((self.work / "pg").stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
