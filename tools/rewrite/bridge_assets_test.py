"""Local checks for the release asset inventory used during a switch."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main

from bridge_assets import allowed_path, candidate_assets, verify_pdf_font


class ReleaseAssets(TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.web = Path(root.name)
        self.assets = self.web / 'assets'
        self.assets.mkdir()

    def file(self, name, size=32):
        (self.assets / name).write_bytes(b'x' * size)

    def test_only_originals_bridge_from_paired_javascript_and_css(self):
        originals = ['Application-BL4zgEdx.js', 'Calendar-1lW52zF9.css']
        for name in originals:
            self.file(name)
            self.file(name + '.br', 10)
            self.file(name + '.gz', 20)
        self.assertEqual([p.name for p in candidate_assets(self.web)], originals)
        for name in originals:
            self.assertFalse(allowed_path('assets/' + name + '.br', '3'))
            self.assertFalse(allowed_path('assets/' + name + '.gz', '3'))

    def test_refuses_unpaired_oversized_and_unrecognized_encodings(self):
        base = 'Application-BL4zgEdx.js'
        self.file(base + '.br', 10)
        with self.assertRaisesRegex(ValueError, 'Incomplete or oversized'):
            candidate_assets(self.web)
        self.file(base)
        self.file(base + '.gz', 32)
        with self.assertRaisesRegex(ValueError, 'Incomplete or oversized'):
            candidate_assets(self.web)
        self.file(base + '.gz', 31)
        self.file('Private-BL4zgEdx.json.gz', 12)
        with self.assertRaisesRegex(AssertionError, r'\.json\.gz$'):
            candidate_assets(self.web)

    def test_only_pinned_pdf_font_matches_new_font_rule(self):
        name = 'assets/NotoSansSC-Dz1u1FRy.ttf'
        self.assertTrue(allowed_path(name, '3'))
        self.assertFalse(allowed_path(name, '81'))
        self.assertFalse(allowed_path('assets/OtherFont-Dz1u1FRy.ttf', '3'))
        with self.assertRaisesRegex(ValueError, 'Unexpected PDF font checksum'):
            verify_pdf_font('site/' + name, 'a' * 64)


if __name__ == '__main__':
    main()
