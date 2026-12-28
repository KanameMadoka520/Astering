"""Audit endpoint and permission tests in a frozen run. Never writes the acceptance ledger.

Checks are intentionally per suite. An unrelated 2xx or a hidden 404 in a
broad endpoint scan cannot replace an expected write/read or ACL denial.
"""
import argparse
import json

from acceptance_groups import GROUPS, requirements

from observe import frozen_catalog, SUITES, catalog, check_run, digest, integration_evidence


def verify(folder, extended=False, identity=False, records=False, access=False, profiles=False, lifecycle=False, retirement=False, files=False, notifications=False, public=False,
           handshake=False, filters=False, compass=False, groups=()):
    ledger=frozen_catalog(folder)
    run = json.loads((folder/'run.json').read_text())
    registered = set(run['suites'])
    if 'providers' in groups and len(integration_evidence(folder,run))!=7:
        raise SystemExit('Missing integration host evidence')
    seen = set()
    required = {'anonymous_http','read_matrix','labels','discussion','webhooks',
                'webhooks_queue','app_tokens','app_key_task','project_keys','shared_records'}
    if records:
        if not extended:
            raise SystemExit('--records requires --extended')
        required.update(('record_effects','record_options','attachment_contention',
                         'markdown_http','record_contention'))
    if extended:
        required.update(('link_records','bot_records','related_events','patch_formats','record_formats'))
    if identity:
        required.update(('identity_contract','identity_links','identity_factors'))
    if access:
        required.update(('teams_contract','settings_contract','credential_audit','credential_pairs',
                         'app_key_team','app_oauth','profile_patch','identity_timezones'))
    if profiles:
        required.update(('directory_contract','avatar_contract','bots_contract','notification_contract',
                         'app_drive','app_client_notifications','app_notifications','app_key_profile','app_key_team'))
    if lifecycle:
        required.update(('bot_retention','bots_contract','recovery_contract','export_contract'))
    if retirement:
        required.update(('app_retirement','app_deletion','retirement_contract'))
    if files:
        required.update(('app_drive','app_storage','storage_access','storage_queries','storage_receipts',
                         'app_key_profile','media_lifecycle','drive_transport','drive_inputs'))
    if notifications:
        required.update(('push_settings','subscription_contract','bark_contract'))
    if public:
        required.add('public_contract')
    if handshake:
        required.add('handshake_contract')
    if filters:
        required.update(('filters','filters_contract'))
    if compass:
        required.update(('compass_contract','app_compass','media_lifecycle'))
    added=requirements(groups)
    required.update(suite for suite,_,_,_ in added.checks)
    required.update(added.anonymous_suite.values())
    for suite in sorted(required):
        if suite not in registered or (folder/(suite+'.error')).exists():
            raise SystemExit('Missing or failed suite: '+suite)
        meta=json.loads((folder/(suite+'.json')).read_text())
        if (meta['suite'] != suite or meta['catalog'] != digest(ledger)
                or meta['fingerprint'] != digest(SUITES[suite])):
            raise SystemExit('Changed suite or catalogue: '+suite)
        for key,engine,codes in meta['requests']:
            seen.update((suite,engine,int(key[-3:]),c) for c in codes)

    checks=added.checks

    def require(suite, cases, status=200, engines=('old','rust')):
        for index in cases:
            for engine in engines:
                checks.add((suite,engine,index,status))

    def local(suite, cases, status=200):
        require(suite,cases,status,engines=('rust',))

    # Each positive observation comes from tests with state assertions.
    record_groups = {
        'shared_records': {
            200:[101,104,105,106,162,163,164,264,266],
            201:[102,265],204:[103,267],
        },
        'discussion': {200:[257,260,261,262,367,369],201:[258,368],204:[259]},
        'webhooks': {200:[214,217,352,354,356,366],201:[215,353]},
    }
    record_groups['shared_records'][204].extend([216,355])
    positive = added.positive
    for suite,statuses in record_groups.items():
        for status,ids in statuses.items():
            require(suite,ids,status)
            positive.update(ids)

    for entry in catalog():
        i=int(entry.key[-3:])
        if i in positive:
            auth_suite=added.anonymous_suite.get(i, 'read_matrix' if entry.method=='GET' else 'anonymous_http')
            require(auth_suite,[i],added.anonymous.get(i,401))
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
    if extended:
        # Additional business checks, including old -> new -> old rereads.
        require('link_records',[101,104,162,164,257,260,262,264,266,367])
        require('link_records',[102,104,164,257,258,262,264,267,367,368,369],403)
        require('link_records',[102,258,265,368],201)
        require('link_records',[267],204)
        local('link_records',[265,266],403)
        require('link_records',[257],401,engines=('old',))
        local('link_records',[257],400)
        require('bot_records',[101,104,106,162,164,260,262,264,266,367,369])
        require('bot_records',[102,258,265,368],201)
        require('bot_records',[103,104,106,162,164,257,258,260,262,264,367,368],403)
        require('bot_records',[104,162,264],401)
        require('bot_records',[267],204)
        local('related_events',[162,164,262,266])
        local('related_events',[102,258,265],201)
        local('related_events',[259,267],204)
        local('related_events',[164],409)
        local('related_events',[265],400)
        local('related_events',[265],403)
        for code in (200,304,403,415,422):
            require('patch_formats',[105],code)
        local('patch_formats',[105],409)
        for code in (200,403):
            require('patch_formats',[163,261],code)
        require('record_formats',[104,105,162,163,164,260,261,367,369])
        require('record_formats',[102,258,368],201)
        require('record_formats',[164],409)
        local('record_formats',[105,163,258,261,368,369],422)
    if records:
        # Keep denial and format checks separate. Don't infer a conditional
        # response from a 200 or depend on a particular winner of a write race.
        scoped = [*range(101,107),*range(162,165),*range(257,263),
                  *range(264,268),367,368,369]
        assert len(scoped) == 22 and set(scoped) <= positive
        writes = [102,106,164,258,262,265,266,368,369]
        patch = [105,163,261]
        for suite in ('record_options', 'markdown_http'):
            ids = scoped if suite=='record_options' else [101,102,104,105,106,162,163,164,257,258,260,261,262]
            for i in ids:
                success = 201 if i in (102,258,265,368) else 204 if i in (103,259,267) else 200
                require(suite,[i],success)
            require(suite,ids,401)
            require(suite,patch,304)
        require('markdown_http',[104,162,260],304)
        require('markdown_http',[104,162,260,*patch],403)
        require('markdown_http',[101,102,104,106,162,164,257,258,260,262],422)
        require('markdown_http',[164],409)
        require('record_options',[i for i in scoped if i!=101],403)
        require('record_options',range(257,263),404)
        for status in (415,422):
            require('record_options',writes+patch,status)
        require('record_options',writes,400)
        for status in (401,403,404):
            require('record_effects',[103,367,368,369],status)
        require('record_effects',[102,258,265,368],201)
        require('record_effects',[103],204)
        require('record_effects',[104,264,367,369])
        require('record_effects',[368,369],422)
        require('record_effects',[369],400)
        require('record_contention',[257,264,367],engines=('old',))
        local('record_contention',[102,258,368],201)
        local('record_contention',[103,259],204)
        local('record_contention',[264,367])
        require('attachment_contention',[257])
        local('attachment_contention',[253,258],201)
        local('attachment_contention',[253,257,258],403)
    if identity:
        # One successful login never substitutes for a device boundary or
        # rejected second factor. Require these in the named cross-version suites.
        factors = {
            'identity_contract': {
                303:[200,403],304:[204,403],305:[204,403],
                306:[200,401,403,409],307:[200,401,403,412],
                328:[200],329:[204,403,404],364:[200,401],
            },
            'identity_factors': {
                322:[200,401,403,412,422],331:[200,401],334:[200,401,412],337:[200,401],
                347:[200,401,412],348:[200,412],349:[200,412],
                350:[200,403,412],351:[200,401,403,412],
            },
        }
        for suite, cases in factors.items():
            for i, codes in cases.items():
                positive.add(i)
                for code in codes:
                    require(suite,[i],code)
        require('identity_links',[337])
        require('identity_links',range(347,352),412)
        local('identity_links',[338],304)
        require('read_matrix',[303],403)
        require('read_matrix',[328,331,337,347,351],401)
        require('anonymous_http',[304],403)
        require('anonymous_http',[305,307],422)
        require('anonymous_http',[306,322,329,334,348,349,350,364],401)
    if access:
        # Project inheritance, team visibility, revocation and role changes.
        # app_key_team repeats each operation under a scoped key and a denied key.
        teams={
            178:[200,403],179:[201,400,403,409,422],180:[204,403],181:[200,403,422],
            182:[200,403],183:[201,400,403,409,422],184:[200,403],185:[204,403],186:[200,403,422],
            281:[200,401],282:[201,401,422],283:[204,401,403,500],284:[200,304,403],
            285:[200,401,403],286:[200,401,403,422],287:[201,401,403,404,409,422],
            288:[204,400,401,403,412],289:[200,400,401,403],
        }
        for i,codes in teams.items():
            positive.add(i)
            for code in codes:
                require('teams_contract',[i],code)
            local('app_key_team',[i],codes[0])
            local('app_key_team',[i],401)
        local('teams_contract',[289],422)
        require('teams_contract',[283],404,engines=('old',))
        for code in (200,400,401,413,415,422):
            require('settings_contract',[338,339],code)
        require('settings_contract',[338],304)
        for code in (200,304,422):
            require('profile_patch',[338],code)
        for code in (200,401):
            require('settings_contract',[362],code)
            require('identity_timezones',[339,362],code)
        require('identity_timezones',[338,339],400)
        positive.update((338,339,362))
        for code,indices in ((200,[297,298,299,344]),(201,[300,345]),(204,[301,346])):
            positive.update(indices)
            require('credential_pairs',indices,code)
            require('credential_pairs',indices,401)
        require('credential_pairs',[301],403)
        local('credential_pairs',[297,298],400)
        local('credential_audit',[300,301],500)
        local('credential_audit',[300],201)
        local('credential_audit',[301],204)
        local('app_tokens',[300],422)
        local('app_tokens',[301],403)
        require('app_oauth',[344])
        require('app_oauth',[345],201)
        require('app_oauth',[346],204)
        local('app_oauth',[344],401)
    if profiles:
        # Some transport failures are injected at COMMIT, after the write
        # statements. Require both the failure and the successful retry.
        for suite,methods in {
            'directory_contract':{302:[200,401],365:[200,401]},
            'avatar_contract':{
                64:[200,304,401,422],330:[200,400,401,422,500],331:[200,401],
                332:[200,304,401,412,422],333:[200,401,412,422],
            },
            'bots_contract':{
                308:[200,401,422],309:[201,400,401,412,422],310:[204,401,404],
                311:[200,304,401,404],312:[200,304,401,404,422],313:[200,401,404,422],
            },
            'notification_contract':{
                68:[200,401,403],145:[204,401,403,500],146:[200,401,403],
                147:[200,401,403,500],148:[200,401],149:[200,401,403,422,500],
                314:[201,400,401,422,500],
            },
        }.items():
            for i,codes in methods.items():
                positive.add(i)
                for code in codes:
                    require(suite,[i],code)
        local('bots_contract',[310,311,312,313],412)
        local('bots_contract',[312],409)
        local('app_drive',[64],304)
        local('app_notifications',range(145,150),401)
        local('app_client_notifications',[314],409)
        local('app_client_notifications',[68],403)
        local('app_key_profile',[302,331,365],401)
        local('app_key_team',[365],200)
        local('app_key_team',[308,365],401)
        require('anonymous_http',[145,147,149,309,310,312,313,314,330,332,333],401)
    if lifecycle:
        # Keep suite-level distinctions. Old services never produced some
        # of the safe failure states introduced by Rust.
        require('bots_contract',[310],204)
        require('bots_contract',[310],401)
        require('bots_contract',[310],404)
        require('bot_retention',[311],404)
        for code in (204,404,409):
            local('bot_retention',[310],code)
        positive.add(310)
        for suite,methods in {
            'recovery_contract':{
                315:[200,400,412,422],323:[200,400,412,422],324:[200,400,404,412,422],
                334:[200,401,412],335:[200,400,401,403,422],336:[401,412,429],
            },
            'export_contract':{
                319:[200,401],320:[200,401,403,404,422],321:[200,401,403,422],
            },
        }.items():
            for i,codes in methods.items():
                positive.add(i)
                for code in codes:
                    require(suite,[i],code)
        local('recovery_contract',[336])
        for code in (429,500,503):
            local('recovery_contract',[335],code)
        local('export_contract',[321],409)
    if retirement:
        positive.update((316,317,318))
        for code in (204,401,403,422):
            require('retirement_contract',[316,317,318],code)
        require('retirement_contract',[317],400)
        local('retirement_contract',[317,318],409)
        local('retirement_contract',[318],404)
        local('app_retirement',[318],409)
        local('app_deletion',[318],503)
    if files:
        positive.update((*range(85,93),*range(357,362)))
        # Require a full lifecycle across engines. A blob's 200 response
        # alone does not establish access to a task or permanent deletion.
        require('media_lifecycle',[85,86,87,88,89,90,92,357])
        require('media_lifecycle',[87],409)
        require('media_lifecycle',[90,92],404)
        require('drive_inputs',range(85,90))
        require('drive_inputs',[85,87,88,89],422)
        require('drive_inputs',[87,89],404)
        require('drive_inputs',[88],403)
        require('drive_inputs',[87,88,89],409)
        require('anonymous_http',range(86,90),401)
        require('read_matrix',[85,90,91,92],401)
        local('app_key_profile',[85],401)
        local('app_drive',range(85,93))
        for i,codes in {86:[413],87:[404,409,500],88:[403,409],89:[403,409,412,422],
                        90:[206,304,404,416],91:[304,404,422],92:[404]}.items():
            for code in codes:
                local('app_drive',[i],code)
        for code in (200,401,404):
            require('drive_transport',[90,91,92],code)
        require('drive_transport',[90,91],304)
        for code in (206,412,416):
            require('drive_transport',[90],code)
        require('app_storage',range(357,362))
        for code in (200,401):
            require('storage_queries',range(357,362),code)
            local('storage_access',range(357,362),code)
        require('storage_queries',range(358,362),422)
        require('storage_queries',[358,359],400)
        local('storage_receipts',[358,359])
    if public:
        positive.update((98,99))
        require('public_contract',[98,99])
        require('anonymous_http',[98,99])
        local('public_contract',[98],500)
    if notifications:
        positive.update((227,228,325,326,327))
        for code in (401,403,404,422):
            require('subscription_contract',[227,228],code)
        require('subscription_contract',[227],204)
        require('subscription_contract',[228],201)
        require('subscription_contract',[228],412)
        require('read_matrix',[325],401)
        require('anonymous_http',[227,228,326,327],401)
        require('bark_contract',[325])
        local('bark_contract',[326],201)
        require('push_settings',[325])
        for code in (201,400):
            require('push_settings',[326,327],code)
        for code in (409,422):
            require('push_settings',[326],code)
        local('push_settings',[325,326,327],401)
        local('push_settings',[327],409)
    if handshake:
        for i,codes in {63:[200,422],107:[200,400,403,412,422],108:[200,401],
                        150:[200,403,422],151:[200,400,401,422],363:[200,400,401]}.items():
            positive.add(i)
            for code in codes:
                require('handshake_contract',[i],code)
        local('handshake_contract',[150],400)
        local('handshake_contract',[107,108,151],500)
        require('handshake_contract',[171],201)
        require('handshake_contract',[172],204)
    if filters:
        positive.update(range(93,98))
        for suite in ('filters','filters_contract'):
            require(suite,[93],201)
            require(suite,[94],204)
            require(suite,[95,96,97])
        for code in (401,403):
            require('filters_contract',range(93,98),code)
        for code in (404,412):
            require('filters_contract',range(94,98),code)
        require('filters_contract',[95,96],304)
        require('filters_contract',[93,96],400)
        require('filters_contract',[93,96,97],422)
        local('filters_contract',[93,94,96,97],500)
        local('filters_contract',[94,96,97],409)
    if compass:
        positive.update(range(69,85))
        for i,codes in {
            69:[204,400,403,409,422],70:[200,304,403,404],71:[200,304,400,422],
            72:[200,403,409],73:[200,403],74:[200,403],75:[200,403,409,422],
            77:[201,400,422],78:[200,304,403],79:[200,304,422],80:[200,403,409],
            81:[200,403,422],82:[201,400,422],84:[200,403]
        }.items():
            for code in codes:
                require('compass_contract',[i],code)
        require('app_compass',[76])
        require('media_lifecycle',[83])
        require('media_lifecycle',[83],404)
        require('anonymous_http',[69,71,72,75,77,79,80,82],401)
        require('read_matrix',[70,73,74,76,78,81,83,84],401)
        require('read_matrix',[70,73,74,78,81,83,84],404)
        local('app_compass',[69,70,73,74,77,78,79,81,82,84],403)
        local('app_compass',[69,71,75,79,82],409)
        local('app_compass',[83],304)
        local('app_compass',[83],404)
    for suite,engine,i,code in sorted(checks-seen):
        print(f'MISSING {suite} {engine} SDK-{i:03d} HTTP {code}')
    if checks-seen:
        raise SystemExit(1)
    print(f'PASS {len(positive)} methods, {len(checks)} required observations, {len(required)} suites')
    if 'providers' in groups:
        print('Seven provider successes used the separately linked application library with a local peer.')
    print('Evidence only. Review side effects, known differences and permission scopes before sign-off.')


if __name__ == '__main__':
    args=argparse.ArgumentParser(description=__doc__)
    args.add_argument('run')
    args.add_argument('--extended',action='store_true',help='Require link, bot, outbox, PATCH and Unicode suites too.')
    args.add_argument('--identity',action='store_true',help='Also require device, settings and factor checks in both services.')
    args.add_argument('--records',action='store_true',help='Require feature switches, representation and concurrency checks.')
    args.add_argument('--access',action='store_true',help='Require teams, project grants, profile and token checks.')
    args.add_argument('--profiles',action='store_true',help='Require profile, directory, avatar, bot and notification checks.')
    args.add_argument('--lifecycle',action='store_true',help='Require bot succession, recovery and private data export checks.')
    args.add_argument('--retirement',action='store_true',help='Require cancellation, confirmation and account retirement.')
    args.add_argument('--files',action='store_true',help='Require file, media, cleanup and transfer checks.')
    args.add_argument('--notifications',action='store_true',help='Require subscription and Bark settings checks.')
    args.add_argument('--public',action='store_true',help='Require anonymous health and info including outages.')
    args.add_argument('--handshake',action='store_true',help='Require login, OAuth and link renewal checks.')
    args.add_argument('--filters',action='store_true',help='Require saved filter, virtual project and transaction checks.')
    args.add_argument('--compass',action='store_true',help='Require private and team spaces, revisions and media.')
    args.add_argument('--group',choices=sorted(GROUPS),action='append',default=[],dest='groups',
                      help='Additional reviewed endpoints. May be repeated.')
    flags=args.parse_args()
    verify(check_run(flags.run),flags.extended,flags.identity,flags.records,flags.access,flags.profiles,flags.lifecycle,flags.retirement,
           flags.files,flags.notifications,flags.public,flags.handshake,flags.filters,flags.compass,flags.groups)
