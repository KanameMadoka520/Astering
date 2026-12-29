"""Contract checks for the isolated board gesture benchmark."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import tempfile
import unittest

from response import board_timing, summary
from network_report import report as network_report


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

    def test_first_visit_and_actual_dispatch_are_independent(self):
        samples = [dict(self.gesture, revisit=False, requests=1, requestAt=21, full=350),
                   dict(self.gesture, revisit=False, requests=0),
                   dict(self.gesture, revisit=True, requests=2, requestAt=9, full=492)]
        samples += [dict(self.gesture, revisit=True, requests=0)] * 18
        report = self.report(open=samples)
        self.assertIn('first visit task GET n 1 median 350 p95 n/a', report)
        self.assertIn('first visit no task GET n 1', report)
        self.assertIn('revisit task GET n 1 median 492 p95 n/a', report)
        self.assertIn('revisit no task GET n 18', report)
        self.assertIn('total requests 2 median dispatch 9', report)
        self.assertIn('open full first [350] n 21 median 31 p95 350', report)
        for bad in (dict(revisit=True), dict(requests=1, revisit=True),
                    dict(requests=0, revisit=False, requestAt=8), dict(requests=-1, revisit=True)):
            with self.assertRaises(ValueError):
                self.report(open=[dict(self.gesture, **bad)] + samples[1:])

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

    def test_second_visit_and_request_counts(self):
        phases = {name: dict(rows=[['board', 30, 70, 120, 10], ['projects', 5, 25, 50, 20]])
                  for name in ('cold', 'warm')}
        phases.update({name: dict(up=220, rows=[['task', 240, 280, 290, 10]])
                       for name in ('firstDetail', 'nextDetail')})
        warm = dict(ms=135, js=0, open=self.gesture, close=self.gesture)
        self.trial.update(slow=True, phases=phases, warm=warm)
        report = self.report()
        self.assertIn('after reload text [20]', report)
        self.assertIn('[(30, 20, 15)]', report)
        self.assertIn('[(20, 50)]', report)
        with self.assertRaises(ValueError):
            self.report(warm=dict(ms=135, js=0))
        with self.assertRaises(ValueError):
            self.report(warm=dict(warm, open=dict(self.gesture, text=None)))
        phases['warm']['rows'].append(['board', 60, 110, 125, 5])
        with self.assertRaises(ValueError):
            self.report()

    def test_failed_or_nonfinite_hit_test_is_not_counted(self):
        for settled in (None, float('nan'), False, 9):
            self.trial['stations'] = [dict(active=10, settled=settled)]
            with self.assertRaises(ValueError):
                self.report()


    def test_overlap_excludes_idle_gaps_and_double_counting(self):
        rows = [['board', 5, 6, 100, 1], ['projects', 1, 2, 15, 1],
                ['projects', 25, 30, 65, 1], ['projects', 25, 40, 50, 1],
                ['projects', 85, 90, 110, 1]]
        trial = dict(phases=dict(cold=dict(rows=rows)), load=154)
        self.assertEqual(board_timing(trial, 'cold'), (5, 65, 44))


class NetworkReport(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        gesture = dict(queue=5, text=20, primary=22, full=31)
        resources = dict(js=100, css=30, images=5, fonts=10, api=70)
        rows = [['index-js', 2, 3, 10, 4], ['user-token-refresh', 11, 12, 14, 2],
                ['user', 14, 15, 17, 1], ['projects', 18, 19, 20, 1],
                *[['projects', 21, 22, 23, 1]] * 3, ['board', 21, 22, 24, 1]]
        detail = dict(up=200, full=231, rows=[['DetailFields-js', 202, 205, 215, 8],
                                              ['task', 210, 216, 225, 1]])
        phases = dict(cold=dict(rows=rows), warm=dict(rows=rows), firstDetail=detail, nextDetail=detail)
        trial = dict(version='153.0.0.1', slow=True, initial=resources, fields=resources,
                     load=45, phases=phases, open=[gesture]*2, close=[gesture]*2,
                     warm=dict(ms=40, js=0, open=gesture, close=gesture), extra='sensitive')
        for kind in ('cache', 'wire'):
            for batch in 'AB':
                for revision in (1, 2):
                    name = self.root / f'{kind}{batch}{revision}'
                    name.with_suffix('.exit').write_text('0')
                    name.with_suffix('.pressure').write_text('some avg10=1.04')
                    name.with_suffix('.log').write_text('\n'.join(
                        json.dumps(dict(trial, width=width, rate=rate, mobile=mobile, noWorker=kind == 'wire'))
                        for width, rate, mobile in ((390, 4, True), (1366, 1, False))))

    def test_complete_pairs_emit_only_metrics(self):
        report = network_report(self.root, [1, 2])
        self.assertNotIn('sensitive', report)
        self.assertEqual(report.count('class="chart"'), 56)
        self.assertEqual(report.count('class="strip"'), 224)
        with self.assertRaises(ValueError):
            network_report(self.root, [1, 1])

    def test_missing_or_unconfirmed_observations(self):
        path = self.root / 'wireB2.log'
        text = path.read_text()
        for before, after in [('153.0.0.1', '153.0.0.2'), ('"noWorker": true', '"noWorker": false'),
                              ('"projects", 21', '"other", 21'), ('"board", 21', '"board", 15'),
                              ('"task", 210', '"task", 190'), ('"task", 210', '"task", 218'),
                              ('"full": 231', '"full": 241'), ('"css": 30', '"css": NaN')]:
            path.write_text(text.replace(before, after, 1))
            with self.subTest(key=before, value=after), self.assertRaises(ValueError):
                network_report(self.root, [1, 2])
        path.write_text(text)
        path.with_suffix('.exit').write_text('1')
        with self.assertRaises(ValueError):
            network_report(self.root, [1, 2])


if __name__ == '__main__':
    unittest.main()
