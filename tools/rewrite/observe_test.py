"""Offline tests for the SDK witness mapper and privacy boundary."""
import ipaddress
import requests
import json
from pathlib import Path
import tempfile
import unittest

from observe import Observer, SUITES, catalog


class Witness(unittest.TestCase):
    def setUp(self):
        self.tracker = Observer(ipaddress.ip_network('172.30.0.0/16'))

    def test_whole_catalog(self):
        for row in catalog():
            path = '/api/v2/' + '/'.join('24' if part is None else part for part in row.pattern)
            self.assertEqual(self.tracker.match(row.method, path), row.key, row.name)
        for file in SUITES.values():
            self.assertTrue(file.is_file())

    def test_router_precedence(self):
        match = self.tracker.match
        self.assertEqual(match('PUT','/api/v2/tasks/bulk'), 'SDK-241')
        self.assertEqual(match('PUT','/api/v2/tasks/42'), 'SDK-247')
        self.assertIsNone(match('PUT','/api/v2/tasks//'))
        self.assertIsNone(match('GET','/api/v1/tasks/42'))
        self.assertIsNone(match('OPTIONS','/api/v2/tasks/42'))

    def test_interrupted_calls_are_diagnosable_but_never_counted(self):
        req = requests.Request('GET', 'http://127.0.0.1:32100/api/v2/tasks/123?q=do-not-log').prepare()
        error = requests.ConnectionError('do-not-log')
        self.tracker.failed(req, error)
        self.assertEqual(error.astering_method,'SDK-245')
        self.assertFalse(self.tracker.seen)

    def test_excludes_outside_services_and_redacts_values(self):
        for url in ('https://example.test', 'http://127.0.0.1:80', 'http://172.31.0.9:3456'):
            self.tracker.record('GET',url+'/api/v2/tasks/9',200)
        self.assertFalse(self.tracker.seen)
        for status in (200, 200, 401):
            self.tracker.record('GET','http://127.0.0.1:30001/api/v2/tasks/private-id?q=private-text',status)
        self.tracker.record('GET','http://172.30.0.5:3456/api/v2/tasks/private-id',403)
        with tempfile.TemporaryDirectory() as work:
            output = Path(work)/'records.json'
            self.tracker.save(output,'board')
            report = output.read_text()
        self.assertNotIn('private-',report)
        self.assertNotIn('127.0.0.1',report)
        self.assertEqual(json.loads(report)['requests'],
                         [['SDK-245','old',[403]],['SDK-245','rust',[200,401]]])


if __name__ == '__main__':
    unittest.main()
