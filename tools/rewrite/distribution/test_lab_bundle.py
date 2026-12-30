"""Only the explicit, independently pinned local archive is eligible."""

import argparse
from contextlib import redirect_stderr
from dataclasses import replace
from io import StringIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from lab_bundle import Bundle, ORIGINAL, select_bundle


class LabRelease(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.bundle = Bundle("dist325a", "1" * 40, "2" * 64)
        self.folder = self.root / self.bundle.directory
        self.folder.mkdir()
        self.archive = self.folder / "Astering-v3.0.0-dev-linux-amd64-111111111111.tar.gz"
        self.archive.touch()

    def parse(self, *args):
        with patch("sys.argv", ["probe", *args]), redirect_stderr(StringIO()):
            return select_bundle(argparse.ArgumentParser())[1]

    def test_digest_and_commit_must_be_supplied_together(self):
        self.assertEqual(self.parse(), ORIGINAL)
        for args in (
            ("--bundle", "dist325a"),
            ("--sha256", self.bundle.digest),
            ("--commit", self.bundle.revision, "--bundle", "dist325a"),
        ):
            with self.subTest(args=args), self.assertRaises(SystemExit) as exc:
                self.parse(*args)
            self.assertEqual(exc.exception.code, 2)
        selected = self.parse(
            "--bundle", "dist325a", "--commit", self.bundle.revision, "--sha256", self.bundle.digest
        )
        self.assertEqual(selected, self.bundle)
        self.assertEqual(selected.locate(self.root), self.archive)

    def test_release_archive_and_ambiguous_names(self):
        release = self.folder / "Astering-v3.0.0-linux-amd64-111111111111.tar.gz"
        release.touch()
        with self.assertRaises(ValueError):
            self.bundle.locate(self.root)
        self.archive.unlink()
        self.assertEqual(self.bundle.locate(self.root), release)
        self.archive.symlink_to(self.folder / "does-not-exist")
        with self.assertRaises(ValueError):
            self.bundle.locate(self.root)

    def test_rejects_directory_aliases_and_shortened_pins(self):
        for key, value in (
            ("directory", "../dist325a"),
            ("directory", str(self.folder)),
            ("directory", "dist325a/"),
            ("revision", "1" * 12),
            ("digest", "2" * 63),
            ("digest", "G" * 64),
        ):
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                replace(self.bundle, **{key: value}).locate(self.root)
        self.archive.rename(self.archive.with_suffix(".old"))
        with self.assertRaises(ValueError):
            self.bundle.locate(self.root)

    def test_rejects_symlinked_archive_or_build_directory(self):
        file = self.root / "other-test.gz"
        self.archive.rename(file)
        self.archive.symlink_to(file)
        with self.assertRaises(ValueError):
            self.bundle.locate(self.root)
        self.archive.unlink()
        file.rename(self.archive)
        real = self.root / "actual"
        self.folder.rename(real)
        self.folder.symlink_to(real)
        with self.assertRaises(ValueError):
            self.bundle.locate(self.root)
