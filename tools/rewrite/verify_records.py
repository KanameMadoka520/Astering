"""Audit the trace of the shared-record tests. Never writes the acceptance ledger.

Checks are intentionally per suite. An unrelated 2xx or a hidden 404 in a
broad endpoint scan cannot replace an expected write/read or ACL denial.
"""
import argparse
import json

from observe import frozen_catalog, SUITES, catalog, check_run, digest


def verify(folder):
    ledger=frozen_catalog(folder)
    registered = set(json.loads((folder/'run.json').read_text())['suites'])
    seen = set()
    required = {'anonymous_http','read_matrix','labels','discussion','webhooks',
                'webhooks_queue','app_tokens','app_key_task','project_keys','shared_records'}
    for suite in sorted(required):
        if suite not in registered or (folder/(suite+'.error')).exists():
            raise SystemExit('Missing or failed suite: '+suite)
        meta=json.loads((folder/(suite+'.json')).read_text())
        if (meta['suite'] != suite or meta['catalog'] != digest(ledger)
                or meta['fingerprint'] != digest(SUITES[suite])):
            raise SystemExit('Changed suite or catalogue: '+suite)
        for key,engine,codes in meta['requests']:
            seen.update((suite,engine,int(key[-3:]),c) for c in codes)

    checks=set()

    def require(suite, cases, status=200, engines=('old','rust')):
        for index in cases:
            for engine in engines:
                checks.add((suite,engine,index,status))

    def local(suite, cases, status=200):
        require(suite,cases,status,engines=('rust',))

    # Each positive observation comes from tests with state assertions.
    groups = {
        'shared_records': {
            200:[101,104,105,106,162,163,164,264,266],
            201:[102,265],204:[103,267],
        },
        'discussion': {200:[257,260,261,262,367,369],201:[258,368],204:[259]},
        'webhooks': {200:[214,217,352,354,356,366],201:[215,353]},
    }
    groups['shared_records'][204].extend([216,355])
    positive = set()
    for suite,statuses in groups.items():
        for status,ids in statuses.items():
            require(suite,ids,status)
            positive.update(ids)

    for entry in catalog():
        i=int(entry.key[-3:])
        if i in positive:
            require('read_matrix' if entry.method=='GET' else 'anonymous_http',[i],401)
    require('shared_records',[103,104,105,106,162,163,164,215,216,217,259,261,
                              264,265,266,267,355,356,369],403)
    require('shared_records',[260],404)
    require('shared_records',[164],409)
    require('shared_records',[265],400)
    require('shared_records',[217,356],422)
    require('webhooks',[214],403)
    require('discussion',[257,258,259,262,367,368],403)

    local('labels',[104,162],304)
    local('labels',[163],409)
    local('webhooks',[215,217,353,356],422)
    local('webhooks_queue',[214,217])
    local('webhooks_queue',[216],204)
    local('project_keys',[162,164,352],401)
    local('project_keys',[214],403)
    local('project_keys',[366])
    local('app_tokens',[257,260,368],401)
    local('app_key_task',[101,104,105,106,264,266])
    local('app_key_task',[102,265,368],201)
    local('app_key_task',[103,267],204)
    for suite,engine,i,code in sorted(checks-seen):
        print(f'MISSING {suite} {engine} SDK-{i:03d} HTTP {code}')
    if checks-seen:
        raise SystemExit(1)
    print(f'PASS {len(positive)} methods, {len(checks)} required observations, {len(required)} suites')
    print('Evidence only. Review side effects, known differences and permission scopes before sign-off.')


if __name__ == '__main__':
    args=argparse.ArgumentParser(description=__doc__)
    args.add_argument('run')
    verify(check_run(args.parse_args().run))
