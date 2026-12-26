"""Private, read-only static fixture roots for bandwidth experiments."""
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

preview = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'preview.py'))
resolve = preview['preview_root']


class Bundles(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        environ = patch.dict(os.environ, {'ASTERING_LAB_DIR': str(root)})
        environ.start()
        self.addCleanup(environ.stop)
        self.directory = root / 'board/bundles/example'
        self.directory.mkdir(parents=True)
        self.outside = root / 'elsewhere'
        self.outside.mkdir()

    def fixture(self):
        (self.directory / 'index.html').write_bytes(b'<html></html>')
        (self.directory / '.vite').mkdir()
        (self.directory / '.vite/manifest.json').write_bytes(b'{}')
        (self.directory / 'assets').mkdir()

    def test_existing_default_and_complete_fixture(self):
        self.assertEqual(resolve(), preview['ROOT'] / 'web/dist')
        with self.assertRaises(SystemExit):
            resolve('example')
        self.fixture()
        self.assertEqual(resolve('example'), self.directory)

    def test_only_simple_variants(self):
        self.fixture()
        for value in ('../example', '/example', str(self.directory), '', '.', 'example/', 'a' * 42):
            with self.subTest(value), self.assertRaises(SystemExit):
                resolve(value)

    def test_symlinks_are_rejected(self):
        self.fixture()
        (self.directory.parent / 'alias').symlink_to(self.directory)
        with self.assertRaises(SystemExit):
            resolve('alias')
        (self.directory / 'assets/private').symlink_to(self.outside)
        with self.assertRaises(SystemExit):
            resolve('example')


if __name__ == '__main__':
    unittest.main()
