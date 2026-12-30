"""Local checks for the release asset inventory used during a switch."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main

from bridge_assets import (
    DICTIONARY_SOURCE, LANGUAGES, ROOT, allowed_path, candidate_assets, check_dictionary,
    check_dictionary_inventory, source_inventory, verify_pdf_font,
)


class ReleaseAssets(TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.web = Path(root.name)
        self.assets = self.web / 'assets'
        self.assets.mkdir()

    def file(self, name, size=32):
        (self.assets / name).write_bytes(b'x' * size)

    def test_release_300_paths_retain_the_manifest_binding(self):
        old = '../frontend/src/i18n/lang/de-DE.json'
        new = '../' + DICTIONARY_SOURCE + '/de-DE.json'
        row = {'src': old, 'file': 'assets/de-DE-CaLF1Gd_.json'}
        self.assertEqual(source_inventory({old: row}), {new: {**row, 'src': new}})
        with self.assertRaises(AssertionError):
            source_inventory({old: row, new: row})
        with self.assertRaises(AssertionError):
            source_inventory({old: {**row, 'src': new}})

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

    def test_exact_published_language_catalogues(self):
        manifest, files = {}, set()
        for code in LANGUAGES:
            path = f'assets/{code}-AA_123-x.json'
            src = f'{DICTIONARY_SOURCE}/{code}.json'
            self.assertTrue(allowed_path(path, '3'))
            self.assertFalse(allowed_path(path, '81'))
            files.add(path)
            manifest['../' + src] = {'src': '../' + src, 'file': path}
            data = (ROOT / src).read_bytes()
            check_dictionary(path, data, manifest)
            with self.assertRaises(AssertionError):
                check_dictionary(path, data + b' ', manifest)
            with self.assertRaises(AssertionError):
                check_dictionary(path, data, {})
        check_dictionary_inventory(manifest, files)
        check_dictionary_inventory({}, set())
        with self.assertRaises(AssertionError):
            check_dictionary_inventory(manifest, set())
        with self.assertRaises(AssertionError):
            check_dictionary_inventory({}, files)
        for path in ('ar-SA.json', 'en-ABCD1234.json', 'fr-FR-AbCd123.json',
                     'ar-SA-x-AbCd1234.json', 'Other-BL4zgEdx.json', 'private.json'):
            self.assertFalse(allowed_path('assets/' + path, '3'))
        self.file('private-AbCd1234.json')
        with self.assertRaises(AssertionError):
            candidate_assets(self.web)


if __name__ == '__main__':
    main()
