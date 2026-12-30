"""Run HTTP routes against synthetic providers and a fresh .81 schema, with no external credentials."""
from pathlib import Path
import json
import re
from hashlib import sha256
from collections import defaultdict
import os
import subprocess as sp
import tempfile

from postgres_versions import database, baseline
from restore import ROOT, verify_lab
from observe import Observer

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
    'live::tests::diagnostics::provider_diagnostics',
]


# SDK calls that require a synthetic provider in this isolated lab. Test-only
# routers cannot count towards the independent production binary observation.
CHECKS = {23,46,61,62,65,66,67,115,117,122,125,138,139,140,141,167}


def evidence(output):
    matcher = Observer(None)
    seen = defaultdict(set)
    sources = defaultdict(set)
    test = None
    for line in output.splitlines():
        if line.startswith("---- "):
            test = line.split()[1]
        elif line.startswith("A3_HTTP "):
            assert test in TESTS
            verb, path, status = line.split()[1:]
            key = matcher.match(verb, path)
            if not key or int(key[-3:]) not in CHECKS:
                continue
            assert re.fullmatch('[1-5][0-9]{2}', status)
            seen[key].add(int(status))
            sources[key].add(test)
    for key in sorted(seen):
        print('FIXTURE', key, *sorted(seen[key]), *sorted(sources[key]))
    for id in sorted(CHECKS):
        key = f'SDK-{id:03d}'
        assert any(200 <= status < 300 for status in seen[key]), key
    assert {422,429} <= seen['SDK-046']
    assert {404,502} <= seen['SDK-061']
    assert 409 in seen['SDK-023']
    print('PASS', len(CHECKS), 'SDK calls on the isolated Rust test binary with protocol fixtures')


def build():
    result = sp.run(['cargo', 'test', '--locked', '--offline', '-p', 'astering', '--lib',
                     '--no-run', '--message-format=json-render-diagnostics', '-j1'],
                    cwd=ROOT/'server', check=True, text=True, stdout=sp.PIPE)
    targets = [row['executable'] for row in map(json.loads, result.stdout.splitlines())
               if row.get('executable') and 'lib' in row['target']['kind'] and row['profile']['test']]
    assert len(targets) == 1
    return Path(targets[0])


DOMAIN_TESTS = [
    'assistant::tests::domain::real_' + name
    for name in (
        'batch_actions', 'board_actions', 'collaboration_actions', 'compass_actions',
        'image_actions', 'note_actions', 'project_actions', 'read_visibility',
        'routine_actions', 'saved_board_actions', 'secondary_board_impact', 'sharing_actions',
        'wellness_actions',
    )
]


def exercise(target, *, domains=False):
    cases = DOMAIN_TESTS if domains else TESTS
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
                   ASTERING_TEST_WITNESS="1", ASTERING_TEST_PG=base+'conversations', HOME=work, TMPDIR=work)
        result = sp.run([target, '--ignored', '--exact', '--show-output', '--test-threads', '1', *cases],
                        cwd=ROOT/'server', env=env, stdout=sp.PIPE, stderr=sp.STDOUT,
                        text=True, timeout=180)
        with target.open('rb') as binary:
            digest = sha256()
            for chunk in iter(lambda: binary.read(1 << 20), b''):
                digest.update(chunk)
        print('Test binary', digest.hexdigest())
        for line in result.stdout.splitlines():
            if line.startswith(('test result:', 'test ', 'thread ', 'assertion ')):
                print(line[:200])
        result.check_returncode()
        assert all('test '+case+' ... ok' in result.stdout for case in cases)
        if not domains:
            evidence(result.stdout)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--domains',action='store_true',help='Run the database-backed assistant domain tests.')
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    exercise(build(),domains=args.domains)
