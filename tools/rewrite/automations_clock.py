"""Restart a Rust scheduler with missed private reminders, without a browser or model."""
from pathlib import Path
from datetime import datetime, timezone, timedelta
import os
import tempfile
import time

from roundtrip import clients
from restore import database, dump, restore, verify_lab, new, out, psql

BASE = '/ai/automations'


def verify(db, files):
    def count():
        # No notification contents leave the DB.
        return int(out(*psql, db, '-c', "SELECT count(*) FROM notifications WHERE name='ai.automation'"))

    before = count()
    with new(db, files) as url:
        req, _, _, editor, _ = clients(url)
        instant = datetime.now(timezone.utc) + timedelta(seconds=5)
        spec = dict(title="时钟测试", kind="reminder", prompt="校对时间", enabled=True,
                    timezone="Asia/Shanghai", schedule=dict(kind="once", at=instant.isoformat()),
                    notify_on_success=True, notify_on_failure=True)
        a = req(BASE, spec, status=201)
        b = req(BASE, spec, who=editor, status=201)
        paused = req(BASE, {**spec, "enabled": False}, status=201)
        for plan in [a, b]:
            assert plan['next_run']
        assert not paused['next_run']
        assert count() == before
    # Let the due time pass with no client and no process.
    time.sleep(max(0,(instant - datetime.now(timezone.utc)).total_seconds()) + .2)
    for i in [1, 2]:
        with new(db, files, automation_clock=True) as url:
            deadline = time.monotonic() + 30
            while count() < before + 2 and time.monotonic() < deadline:
                time.sleep(.4)
            assert count() == before + 2
            req, own, _, editor, _ = clients(url)
            for plan, actor in [(a, own), (b, editor)]:
                path = BASE + '/' + plan['id']
                current = req(path, who=actor)
                records = req(path + '/runs', who=actor)
                assert records['total'] == 1 and not current['next_run']
                run = records['items'][0]
                assert run['trigger'] == 'schedule' and run['status'] == 'succeeded'
                assert run['notification_status'] == 'sent' and not run['conversation_id']
                req(path, who=editor if actor is own else own, status=404)
            assert req(BASE + '/' + paused['id'] + '/runs')['total'] == 0
            if i == 2:
                # A second tick must not re-enqueue the elapsed one-shots.
                time.sleep(16)
                assert count() == before + 2
            print('Boot', i, 'scheduled once per actor, paused excluded, no replays', flush=True)


if __name__ == '__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('b') as db:
        path = Path(work)
        files = path/'files'
        files.mkdir()
        archive = path/'dump'
        restore(db, archive, dump('reference', archive))
        verify(db, files)
