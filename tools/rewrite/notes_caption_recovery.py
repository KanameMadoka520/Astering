"""Verify caption recovery in real browsers with a private TLS speech peer."""

import argparse
import json
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_cutover import cycle
from browser_cutover_voice import recorder
from browser_env import browser_env
from private_models import SETTINGS, SHARES
from private_models_ui import same_origin
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


def run(db, work, web, lab, out, *, departure=False, expect_loss=False):
    files = work / 'files'
    files.mkdir()
    cli(db, files, "migrate", "up")
    reader = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
    assert reader > 0
    with recorder(db, work, lab) as (connection, token, rule, events, mode):
        rule['allow_shared'] = True
        with candidate(db, files, WEB_ROOT=str(web), MODEL_PRIVATE_UPSTREAMS=json.dumps([rule]),
                       SUPERADMIN_IDS=str(rule['user_id']), **same_origin()) as site:
            call, _, guest = clients(site + '/api', ('mapper', 'reader'))
            call(SETTINGS, dict(connections=[dict(connection, api_key=token)], transcription=connection['id']))
            screens = ((390, 'en'),) if departure else ((320, 'zh-CN'), (390, 'en'))
            script = Path(__file__).resolve().parents[2] / 'web/tests/notes-caption-recovery.mjs'
            for width, language in screens:
                preferences = guest.patch(
                    site + '/api/v2/user/settings/general',
                    json=dict(language=language, frontend_settings=dict(live_notes_auto_append=True)),
                    timeout=10,
                )
                assert preferences.status_code == 200
                setting = call(SETTINGS)
                control = next(row for row in setting['share_controls'] if row['connection_id'] == connection['id'])
                grant = dict(connection_id=connection['id'], version=control['version'],
                             recipients=[dict(id=reader, username='reader')], days=1, allow_automations=False)
                assert call(SHARES, grant, status=201)['added'] == 1
                (choice,) = call('/notes/live-connections', who=guest)
                assert choice['id'].startswith('shared-')
                env = browser_env(lab, 'chromium')
                env.update(LAB_ORIGIN=site, LAB_LOGIN=os.environ['LAB_LOGIN'], CAPTION_OUT=str(out),
                           CAPTION_WIDTH=str(width), CAPTION_LANGUAGE=language, CAPTION_CONNECTION=choice['id'],
                           CAPTION_EXPECT_LOSS='1' if expect_loss else '0')
                with sp.Popen(['node', str(script)], stdin=sp.PIPE, stdout=sp.PIPE,
                              env=env, cwd=ROOT / 'web') as browser:
                    try:
                        mode.write_text('normal')
                        cycle(browser, 'receipt')
                        mode.write_text('hold')
                        share = SHARES + '/' + choice['id'].removeprefix('shared-')
                        if departure:
                            cycle(browser, 'leave')
                            call(share, method='DELETE', status=204)
                            if not expect_loss:
                                cycle(browser, 'revoked-after-leave')
                        else:
                            cycle(browser, 'unknown')
                            if width == 320:
                                call(share, method='DELETE', status=204)
                                cycle(browser, 'revoked')
                            else:
                                cycle(browser, 'changed-account')
                                call(share, method='DELETE', status=204)
                        assert browser.wait(timeout=12) == 0
                    finally:
                        if browser.poll() is None:
                            browser.terminate()
                            try:
                                browser.wait(timeout=6)
                            except sp.TimeoutExpired:
                                browser.kill()
                                browser.wait(timeout=4)
                    print('PASS', width, language, flush=True)
            assert events().count('caption openai') == (1 if departure else 2), events()
            assert not any(line.startswith('unexpected') for line in events()), events()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('web', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--departure', action='store_true', help='check the unconfirmed caption leave guard')
    parser.add_argument('--expect-caption-loss', action='store_true', help='assert the old behavior for comparison')
    args = parser.parse_args()
    if args.expect_caption_loss and not args.departure:
        parser.error('--expect-caption-loss requires --departure')
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    web, out = args.web.resolve(strict=True), args.out.resolve()
    assert web.is_relative_to(lab) and out.is_relative_to(lab)
    out.mkdir()
    with TemporaryDirectory(dir=lab) as temp, database('a') as db:
        work = Path(temp)
        archive = work / 'base'
        restore(db, archive, dump('reference', archive))
        run(db, work, web, lab, out, departure=args.departure, expect_loss=args.expect_caption_loss)


if __name__ == '__main__':
    main()
