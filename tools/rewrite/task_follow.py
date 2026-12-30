"""Exercise the two task-detail applications in separate disposable databases."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import signal
import subprocess

from browser_apps import app_copy, terminate
from browser_env import browser_env
from restore import ROOT, verify_lab
from traffic_http import sql


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('suite', choices=('subscription', 'recurrence', 'deletion', 'deletion-list', 'deletion-home',
                                           'deletion-home-safety', 'deletion-neighbor', 'routine', 'routine-board', 'routine-reset',
                                           'routine-eligibility', 'routine-detail', 'routine-schedule',
                                           'related-description',
                                           'related-description-recovery', 'duplicate-recovery', 'date-shortcut',
                                           'schedule-dates', 'description-transitions', 'scroll-details',
                                           'assignee-persistence', 'legacy-checklist', 'leave-deleted-draft',
                                           'reminders', 'task-label-receipts', 'task-priority-progress',
                                           'task-link-geometry', 'list-actions', 'list-favorite-access',
                                           'task-view-cache', 'description-close', 'description-close-guards', 'description-adjacent',
                                           'task-body', 'task-date-exact', 'task-date-noon'))
    options.add_argument('output', type=Path)
    options.add_argument('web', type=Path)
    options.add_argument('--version', choices=('both', 'legacy', 'candidate'), default='both')
    options.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    observe = options.add_mutually_exclusive_group()
    observe.add_argument('--observe', action='store_true')
    observe.add_argument('--observe-reload', action='store_true')
    args = options.parse_args()
    if args.observe_reload and args.suite != 'duplicate-recovery':
        options.error('--observe-reload requires duplicate-recovery')
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    output = args.output.resolve()
    web = args.web.resolve(strict=True)
    assert output.is_relative_to(lab) and web.is_relative_to(lab)
    script = ROOT / 'web/tests/task-follow-flows.mjs'
    print('Web', sha256((web / '.vite/manifest.json').read_bytes()).hexdigest(), flush=True)
    print('Browser steps', sha256(script.read_bytes()).hexdigest(), flush=True)
    if args.suite == 'description-transitions':
        helper = script.with_name('task-description-flows.mjs')
        print('Description steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    if args.suite in ('assignee-persistence', 'legacy-checklist', 'leave-deleted-draft'):
        helper = script.with_name('task-follow-integrity.mjs')
        print('Task integrity steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    if args.suite == 'reminders':
        helper = script.with_name('task-follow-reminders.mjs')
        print('Task reminder steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    if args.suite in ('task-label-receipts', 'task-priority-progress', 'task-link-geometry'):
        name = 'geometry' if args.suite == 'task-link-geometry' else 'fields'
        helper = script.with_name(f'task-follow-{name}.mjs')
        print('Task detail steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    if args.suite in ('list-actions', 'list-favorite-access'):
        helper = script.with_name('task-follow-list-actions.mjs')
        print('Task list steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    if args.suite == 'task-view-cache':
        helper = script.with_name('task-follow-view-cache.mjs')
        print('Task view steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    if args.suite in ('description-close', 'description-close-guards', 'description-adjacent'):
        helper = script.with_name('task-follow-description-close.mjs')
        print('Task description close steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    if args.suite in ('task-body', 'task-date-exact', 'task-date-noon'):
        name = 'body' if args.suite == 'task-body' else 'date-exact'
        helper = script.with_name(f'task-follow-{name}.mjs')
        print('Task read and date steps', sha256(helper.read_bytes()).hexdigest(), flush=True)
    output.mkdir(mode=0o700, exist_ok=False)
    versions = ('legacy', 'candidate') if args.version == 'both' else (args.version,)
    widths = {
        'description-transitions': (1440, 390),
        'task-body': (1440, 320),
    }.get(args.suite, (None,))
    codes = []
    for version in versions:
        folder = output / version
        folder.mkdir()
        for width in widths:
            with app_copy(version, web) as (origin, db):
                if args.suite in ('deletion-home', 'deletion-home-safety'):
                    assert sql(db, """
                        INSERT INTO users (username, password, email, issuer, language, created, updated)
                        SELECT 'taskdepart', password, 'taskdepart@example.test', 'local', 'en', now(), now()
                        FROM users WHERE username = 'reader' RETURNING 1
                    """) == '1'
                env = browser_env(lab, args.engine)
                env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, APP_EVIDENCE=str(folder), APP_VERSION=version,
                           APP_FOLLOW_CASE=args.suite, APP_FOLLOW_OBSERVE='reload' if args.observe_reload else str(int(args.observe)),
                           SYNTHETIC_LAB_LOGIN=os.environ['LAB_LOGIN'])
                if width is not None:
                    env['APP_FOLLOW_WIDTH'] = str(width)
                label = version if width is None else f'{version} {width}'
                print('Starting', label, args.engine, args.suite, flush=True)
                result = subprocess.run(['node', 'tests/' + script.name], cwd=ROOT / 'web', env=env, timeout=220)
                codes.append(result.returncode)
                print('Result', label, result.returncode, flush=True)
    return int(any(codes))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
