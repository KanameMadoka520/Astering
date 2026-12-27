"""Run HTTP routes against synthetic providers and a fresh .81 schema, with no external credentials."""
from pathlib import Path
import json
import os
import subprocess as sp
import tempfile

from postgres_versions import database, baseline
from restore import ROOT, verify_lab

TESTS = [
    'telemetry::reports::tests::private_browser_signal',
    'drive::unsplash::tests::routes_are_private_and_retain_version_media',
    'imports::cloud::auth::wire::three_grants_import_tasks_via_the_http_routes',
    'imports::sources::planka::tests::route_imports_board_archive_and_discussion',
    'imports::store::tests::atomic_import',
    'live::tests::audio::audio_contract',
    'live::tests::audio::audio_sharing',
    'live::tests::navigation_contract',
    'live::tests::organization_contract',
]


def build():
    result = sp.run(['cargo', 'test', '--locked', '--offline', '-p', 'astering', '--lib',
                     '--no-run', '--message-format=json-render-diagnostics', '-j1'],
                    cwd=ROOT/'server', check=True, text=True, stdout=sp.PIPE)
    targets = [row['executable'] for row in map(json.loads, result.stdout.splitlines())
               if row.get('executable') and 'lib' in row['target']['kind'] and row['profile']['test']]
    assert len(targets) == 1
    return Path(targets[0])


def exercise(target):
    with database('18') as (ip, sql), tempfile.TemporaryDirectory() as work:
        files = Path(work)/'files'
        files.mkdir()
        with baseline(ip, files):
            assert sql('SELECT count(*) FROM migration;') == '169'
        # Neither the existing identity nor conversations database is used.
        for name in ('identity', 'conversations'):
            sql('CREATE DATABASE '+name+' TEMPLATE synthetic;')
        base = f"postgres://lab:{os.environ['LAB_PASSWORD']}@{ip}:5432/"
        env = dict(LAB_PG=ip, DATABASE_URL=base+'identity', ASTERING_SUPERADMIN_IDS='72',
                   ASTERING_TEST_PG=base+'conversations', HOME=work, TMPDIR=work)
        result = sp.run([target, '--ignored', '--exact', '--test-threads', '1', *TESTS],
                        cwd=ROOT/'server', env=env, stdout=sp.PIPE, stderr=sp.STDOUT,
                        text=True, timeout=180)
        print(result.stdout)
        result.check_returncode()
        assert all('test '+case+' ... ok' in result.stdout for case in TESTS)


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    exercise(build())
