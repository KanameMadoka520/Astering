import tempfile
import unittest
from pathlib import Path

from ignored_matrix import parse, reconcile

BINARY = '     Running unittests src/lib.rs (/tmp/astering-1234567890abcdef)\n'
SUMMARY = 'test result: ok. {} passed; 0 failed; {} ignored; 0 measured; {} filtered out;'
UNIT = (BINARY + 'test suite::basic ... ok\ntest suite::first ... ignored, fixture\n'
        'test suite::second ... ignored\n' + SUMMARY.format(1, 2, 0) + '\n')
FIRST = 'test suite::first ... 390 measurement\nok\n' + SUMMARY.format(1, 0, 2)
SECOND = 'test suite::second ... ok\n' + SUMMARY.format(1, 0, 2)


class IgnoredMatrix(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.base = self.write('unit', UNIT)
        self.first = self.write('first', FIRST)
        self.second = self.write('second', SECOND)

    def write(self, name, content, status=0):
        log = self.root / (name + '.log')
        log.write_text(content)
        log.with_suffix('.exit').write_text(str(status))
        return log

    def test_match_names_across_suites_and_ignore_rerun_of_ordinary_tests(self):
        recheck = self.write('recheck', 'test suite::basic ... ok\n' + SUMMARY.format(1, 0, 2))
        report = reconcile(self.base, [self.first, recheck, self.second])
        self.assertEqual((report['ordinary'], report['separate']), (1, 2))
        self.assertEqual(report['cases'][0], {
            'crate': 'astering', 'test': 'suite::first', 'evidence': 'first'})
        self.assertEqual(len(report['evidence_sha256']), 4)

    def test_repeated_pass_does_not_replace_missing_case(self):
        duplicate = self.write('again', FIRST.replace('390', '320'))
        with self.assertRaisesRegex(ValueError, 'suite::second'):
            reconcile(self.base, [self.first, duplicate])

    def test_missing_failed_or_truncated_result_never_counts(self):
        for text in ('', FIRST.split('test result:')[0], FIRST.replace('1 passed', '2 passed'),
                     SECOND.replace('ok\n', 'FAILED\n'), SECOND + '\ntest result: FAILED.'):
            with self.subTest(text=text), self.assertRaises(ValueError):
                parse(text)
        failed = self.write('failure', FIRST, 1)
        with self.assertRaisesRegex(ValueError, 'exit'):
            reconcile(self.base, [failed, self.second])

    def test_filtered_workspace_or_ambiguous_names_rejected(self):
        with self.assertRaisesRegex(ValueError, 'filtered'):
            parse(UNIT.replace('0 filtered', '1 filtered'), workspace=True)
        other = self.write('ambiguous', UNIT + UNIT.replace('astering-', 'other-'))
        with self.assertRaisesRegex(ValueError, 'ambiguous'):
            reconcile(other, [self.first, self.second])

    def test_wrong_version_and_duplicate_logs_are_rejected(self):
        other = self.write('other', FIRST.replace('first', 'third'))
        with self.assertRaisesRegex(ValueError, 'absent'):
            reconcile(self.base, [other, self.first, self.second])
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            reconcile(self.base, [self.first, self.second, self.second])


if __name__ == '__main__':
    unittest.main()
