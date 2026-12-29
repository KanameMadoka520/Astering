"""Rehearse a notebook deletion through the browser on a disposable Rust site."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory
from uuid import uuid4

from account_flow import terminate
from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate

ARTICLE = "Only the lighthouse crew can read this article."
TRANSCRIPT = "The synthetic transcript has an observation at dawn."
TITLES = {"committed": "Morning observations", "blocked": "Wind readings",
          "read-failure": "Afternoon observations", "denied": "Equipment log",
          "conflict": "Radio inventory", "account": "Night observations", "draft": "Draft observation"}


def account(api):
    user = signup()
    user["language"] = "en"
    call(api, "/register", 201, data=user)
    auth = {key: user[key] for key in ("username", "password")}
    return auth, call(api, "/login", data=auth)["token"]


def fixtures(base, modes):
    api = base + "/api"
    owner, token = account(api)
    other, other_token = account(api)

    def note(title, content="", actor=token):
        return call(api, "/notes", 201, token=actor, data=dict(title=title, content=content, pinned=False))

    sibling = note("Safe neighboring note")
    new_account_note = note("Other account notebook", actor=other_token)
    targets, segments, private = {}, {}, {}
    for mode in modes:
        title = TITLES[mode]
        private[mode] = dict(article=f"{ARTICLE} {title}.", transcript=f"{TRANSCRIPT} {title}.")
        target = note(title, private[mode]["article"])
        imported = call(api, f"/notes/{target['id']}/segments/import", 201, token=token,
                        data=dict(client_id=str(uuid4()), text=private[mode]["transcript"], start_ms=0, end_ms=1500,
                                  append_to_article=False, timezone="Asia/Shanghai"))
        targets[mode] = target["id"]
        segments[mode] = imported["segment"]["id"]
    return dict(owner=owner, other=other, private=private, titles=TITLES, targets=targets,
                segments=segments, sibling=sibling["title"], newAccountNote=new_account_note["title"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("--bundle", default="pw314wp")
    parser.add_argument("--width", type=int, choices=(390, 1366), default=1366)
    parser.add_argument("--case", choices=("baseline", *TITLES), action="append", required=True, dest="cases")
    args = parser.parse_args()
    assert re.fullmatch(r"note-removal[0-9]{3}[a-z]", args.evidence)
    assert os.environ.get("ASTERING_TEST_PROFILE") == "opt304"
    assert len(set(args.cases)) == len(args.cases)
    assert "baseline" not in args.cases or (args.cases == ["baseline"] and args.bundle == "pw314wp")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
    evidence = lab / args.evidence
    evidence.mkdir()
    build = dict(profile="opt304", bundle=args.bundle, width=args.width, cases=args.cases)
    for key, path in (("binary_sha256", candidate_binary().resolve(strict=True)),
                      ("manifest_sha256", web / ".vite/manifest.json")):
        with path.open("rb") as stream:
            build[key] = file_digest(stream, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(build, indent=2) + "\n")
    config = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                  WEBHOOKS_ENABLED="false", JOBS_AUTOMATIONS="0", JOBS_MAIL="0",
                  JOBS_REMINDERS="0", JOBS_NOTIFICATION_MAIL="0", JOBS_BARK="0")
    status = 1
    try:
        with TemporaryDirectory(prefix="a3-note-removal-") as temp, database("c") as db:
            files = Path(temp) / "files"
            files.mkdir()
            cli(db, files, "migrate", "init")
            with candidate(db, files, **config, **same_origin()) as base:
                modes = ["committed"] if args.cases == ["baseline"] else args.cases
                payload = fixtures(base, modes)
                payload.update(base=base, evidence=str(evidence), cases=args.cases, width=args.width)
                status = browser_test(base, "tests/note-removal.mjs", cwd=ROOT / "web",
                                      env=browser_env(lab, "chromium"), timeout=130,
                                      isolated=True, payload=json.dumps(payload))
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
    if status:
        raise SystemExit(status)


if __name__ == "__main__":
    main()
