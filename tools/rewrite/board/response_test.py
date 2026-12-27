"""Contract checks for the isolated board gesture benchmark."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import tempfile
import unittest

from response import summary


class ResponseReport(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.paths = [Path(folder.name) / x for x in ('a', 'b')]
        self.gesture = dict(queue=5, text=20, primary=22, full=31)
        self.trial = dict(version='local', width=390, rate=4, mobile=True, slow=False, load=200,
                          initial=dict(js=123), fields=dict(js=456),
                          open=[dict(self.gesture, text=320)] + [self.gesture] * 20,
                          close=[self.gesture] * 21)

    def report(self, **changed):
        for path, trial in zip(self.paths, (self.trial, dict(self.trial, **changed))):
            path.write_text(json.dumps(trial))
        with redirect_stdout(StringIO()) as out:
            summary(self.paths)
        return out.getvalue()

    def test_existing_samples_keep_first_and_show_warm_population(self):
        report = self.report()
        self.assertIn('open text first [320] n 21 median 20 p95 20', report)
        self.assertIn('subsequent 20 median 20.0 p95 20', report)
        self.assertNotIn('stations active', report)

    def test_trial_must_complete_the_same_gestures(self):
        self.trial.update(next=[self.gesture], previous=[self.gesture],
                          stations=[dict(active=12, settled=132)])
        report = self.report()
        self.assertIn('previous text first [20]', report)
        self.assertIn('stations settled first [132]', report)
        with self.assertRaises(ValueError):
            self.report(stations=self.trial['stations'] * 2)
        with self.assertRaises(ValueError):
            self.report(previous=[])

    def test_failed_or_nonfinite_hit_test_is_not_counted(self):
        for settled in (None, float('nan'), False, 9):
            self.trial['stations'] = [dict(active=10, settled=settled)]
            with self.assertRaises(ValueError):
                self.report()


if __name__ == '__main__':
    unittest.main()
