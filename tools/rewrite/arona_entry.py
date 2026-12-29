"""Compare assistant entry waterfalls with one real saved synthetic conversation."""

import argparse
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from archive_http import cli
from arona_flow import reading_record
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from notebook import browser_backend
from preview import preview_root
from restore import ROOT, database, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("current")
    parser.add_argument("--before")
    parser.add_argument("--lazy-before", action="store_true")
    parser.add_argument("--warm-recent", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--empty", action="store_true")
    parser.add_argument("--slow", action="store_true")
    parser.add_argument("--save-data", action="store_true")
    parser.add_argument("--rich", action="store_true")
    parser.add_argument("--retry", action="store_true")
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    args = parser.parse_args()
    verify_lab()
    rich = args.rich or args.retry
    assert re.fullmatch(r"arona-entry-[a-z0-9-]+", args.evidence)
    assert args.engine == "chromium" or not args.slow
    assert not (args.retry and args.before)
    assert not (args.empty and (rich or args.before))
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = lab / args.evidence
    evidence.mkdir()
    sequence = (
        [args.before, args.current, args.current, args.before] if args.before else [args.current]
    )
    with TemporaryDirectory() as temp, database("b") as db:
        files = Path(temp, "files")
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        for index, name in enumerate(sequence):
            root = preview_root(name)
            with browser_backend(
                db,
                files,
                root,
                RATELIMIT_NOAUTHLIMIT="90",
                MAILER_ENABLED="false",
                WEBHOOKS_ENABLED="false",
            ) as base:
                user = dict(signup(), language="en")
                owner = call(base + "/api", "/register", 201, data=user)["id"]
                suffix = (
                    "\n\n**Markers** · [Field guide](https://example.org/guide)"
                    "\n\n![Reference](https://example.org/image.png)"
                    if rich
                    else ""
                )
                conversation = None if args.empty else reading_record(
                    files, owner, 10 + index, "The synthetic survey is complete." + suffix
                )
                payload = dict(
                    base=base,
                    login=dict(username=user["username"], password=user["password"]),
                    name=name,
                    index=index,
                    folder=str(evidence),
                    conversation=conversation,
                    lazy=name == args.current or args.lazy_before,
                    recent=name == args.current and args.warm_recent,
                    slow=args.slow,
                    engine=args.engine,
                    retry=args.retry,
                    rich=rich,
                    saveData=args.save_data,
                )
                status = browser_test(
                    base,
                    "tests/arona-entry.mjs",
                    cwd=ROOT / "web",
                    env=browser_env(lab, args.engine),
                    isolated=True,
                    timeout=165,
                    payload=json.dumps(payload),
                )
                if status:
                    return status
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
