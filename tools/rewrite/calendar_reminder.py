"""Deliver a real calendar reminder to disposable accounts with external delivery disabled."""

import argparse
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
from time import sleep, time

from browser_env import browser_env
from drive_flow import legacy_backend, terminate
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import sql


@contextmanager
def reminder_app(version, web):
    with database("a" if version == "legacy" else "b") as db, TemporaryDirectory() as work:
        path = Path(work)
        archive = path / "seed"
        files = path / "files"
        files.mkdir()
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        if version == "candidate":
            script = (ROOT / "server/migrations/0001_reminders.up.sql").read_text()
            sql(db, "BEGIN;\n" + script + "\nCOMMIT;")
            service = browser_backend(db, files, web, JOBS_REMINDERS="1", MAILER_ENABLED="false",
                                      WEBHOOKS_ENABLED="false", JOBS_BARK="0")
        else:
            service = legacy_backend(db, files)
        with service as origin:
            yield origin, db


def browser(lab, case, suite, task=None):
    version, output, origin, db = case
    folder = output / suite
    folder.mkdir()
    env = browser_env(lab, "chromium")
    env.update(LAB_ORIGIN=origin, LAB_DATABASE=db, CALENDAR_EVIDENCE=str(folder), CALENDAR_VERSION=version,
               CALENDAR_SUITE=suite, SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"])
    if task:
        env["CALENDAR_REMINDER_TASK"] = str(task)
    result = subprocess.run(
        ["flock", str(lab / "interactive.lock"), "nice", "-n15",
         "node", "tests/calendar-flow.mjs"], cwd=ROOT / "web", env=env, timeout=160,
    )
    if result.returncode:
        raise RuntimeError(f"{version} browser {suite} exited {result.returncode}")
    return json.loads((folder / "summary.json").read_text())[suite]


def accounted(case, record):
    version, _, _, db = case
    task, recipient, removed = (record[key] for key in ("id", "recipient", "removed"))
    assert all(type(value) is int and value > 0 for value in (task, recipient, removed))
    got = sql(
        db,
        f"""SELECT count(*) FILTER(WHERE notifiable_id={recipient}),
                   count(*) FILTER(WHERE notifiable_id={removed})
            FROM notifications WHERE name='task.reminder' AND
                 (subject_id={task} OR notification::jsonb#>>'{{task,id}}'='{task}')""",
    )
    assert got in ("0|0", "1|0"), f"{version} owner/revoked reminders {got}"
    if got == "1|0" and version == "candidate":
        assert sql(db, f"SELECT count(*) FROM astering_reminder_receipts WHERE task_id={task}") == "1"
    return got == "1|0"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    args = parser.parse_args()
    verify_lab()
    assert re.fullmatch(r"calendar-flow-reminder-[a-z0-9][a-z0-9-]{0,28}", args.evidence)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    web = preview_root(args.bundle)
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    with ExitStack() as stack:
        cases = []
        for version in versions:
            output = evidence / version
            output.mkdir()
            origin, db = stack.enter_context(reminder_app(version, web))
            cases.append((version, output, origin, db))
        records = [browser(lab, case, "reminder-create") for case in cases]
        waiting = list(zip(cases, records, strict=True))
        while waiting:
            for case, record in waiting[:]:
                if accounted(case, record):
                    waiting.remove((case, record))
                elif time() > record["trigger"] / 1000 + 65:
                    raise RuntimeError(f"{case[0]} did not deliver the scheduled inbox reminder")
            if waiting:
                sleep(3)
        for case, record in zip(cases, records, strict=True):
            browser(lab, case, "reminder-inbox", record["id"])
            assert accounted(case, record)
            print(case[0], "one real in-app reminder, zero after revoking access, no external delivery", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    main()
