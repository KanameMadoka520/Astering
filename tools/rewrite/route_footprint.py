"""Measure compressed response bodies on frozen, isolated cold browser routes."""

import argparse
from datetime import datetime, timezone
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate


BACKEND_SHA = "1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648"
MANIFEST_SHA = "1eb17895f036b462a1cee25847558a8a8baaf260be840b0f404d45d9aa22723a"
PROJECT = "首屏验收 · 潮汐航线"
TASK = "首屏验收 · 靠泊复核"
NOTE = "首屏验收 · 潮汐读数"
CHAT = "首屏验收 · 海图索引"
SPACE = "首屏验收 · 记录图册"
ENTRY = "首屏验收 · 岸线观测"


def sha256(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def phase(evidence, name):
    line = f"{datetime.now(timezone.utc).isoformat()} {name}"
    with (evidence / "phases.log").open("a") as log:
        print(line, file=log)
    print(line, flush=True)


def assets(web):
    manifest = json.loads((web / ".vite/manifest.json").read_text())
    sources = {value["file"]: value.get("src", key) for key, value in manifest.items()}
    files = [path for folder in ("assets", "images") for path in (web / folder).rglob("*")]
    files += [web / name for name in ("sw.js", "favicon.ico", "manifest.webmanifest", "web-version.json")]
    public = {}
    for path in files:
        name = path.relative_to(web).as_posix()
        if not path.is_file() or path.suffix in (".gz", ".br", ".map"):
            continue
        if not re.fullmatch(r"[a-zA-Z0-9._/-]+", name):
            continue
        encoded = path.with_name(path.name + ".gz")
        public["/" + name] = dict(
            source=sources.get(name),
            bytes=path.stat().st_size,
            gzip=encoded.stat().st_size if encoded.is_file() else None,
        )
    return public


def prepare(api, recent_files=None):
    person = signup()
    credentials = {field: person[field] for field in ("username", "password")}
    owner = call(api, "/register", 201, data=person)["id"]
    token = call(api, "/login", data=credentials)["token"]
    call(api, "/user/settings/general", token=token, data=dict(timezone="UTC"), method="PATCH")
    project = call(api, "/projects", 201, token=token, data=dict(title=PROJECT))
    board = next(view["id"] for view in project["views"] if view["view_kind"] == "kanban")
    day = datetime.now(timezone.utc).date().isoformat()
    task = call(api, f"/projects/{project['id']}/tasks", 201, token=token,
                data=dict(title=TASK, due_date=day + "T09:00:00Z"))
    call(api, "/notes", 201, token=token, data=dict(title=NOTE, content="填入潮汐水位和测点时间。"))
    if recent_files is None:
        chat_title = CHAT
        call(api, "/ai/conversations", 201, token=token, data=dict(title=chat_title))
    else:
        from arona_history_window import fill
        fill(recent_files, owner)
        directory = call(api, "/ai/conversations?scope=active&page=1&per_page=30", token=token)
        latest = directory["items"][0]
        assert latest["latest_reply_id"] and latest["title"] == "Atlas 1"
        chat_title = latest["title"]
    space = call(api, "/compass/spaces", 201, token=token, data=dict(title=SPACE))
    call(api, f"/compass/spaces/{space['id']}/entries", 201, token=token,
         data=dict(title=ENTRY, content="<p>岸线与水尺初次观测。</p>", kind="memory", theme="inherit", state="active"))
    return dict(
        credentials=credentials,
        routes={
            "login": dict(url="/login", location="/", selectors=[dict(by='input[autocomplete="username"]'),
                                                     dict(by='input[autocomplete="current-password"]'),
                                                     dict(by='button[type="submit"]')]),
            "home": dict(url="/", selectors=[dict(by="main .primary-block .station-title", text=PROJECT)]),
            "board": dict(url=f"/projects/{project['id']}/{board}",
                          selectors=[dict(by="main [data-open]", text=TASK)]),
            "notes": dict(url="/notes", selectors=[dict(by="main a[data-note] strong", text=NOTE)]),
            "ai": dict(url="/ai", selectors=[dict(by="main button.ar-recent", text=chat_title)]),
            "calendar": dict(url="/calendar", selectors=[dict(by=f'.calendar-screen [data-day="{day}"] .band', text=TASK)],
                             alternate=[dict(by=f'.calendar-screen [data-event^="{task["id"]}:"]', text=TASK),
                                        dict(by=f'.calendar-screen [data-task-id="{task["id"]}"]', text=TASK)]),
            "compass": dict(url="/compass", location=f"/compass/spaces/{space['id']}",
                            selectors=[dict(by="main .cs-page .poster h1", text=SPACE),
                                       dict(by="main #compass-results [data-entry]", text=ENTRY, onscreen=False)]),
        },
    )


def journey(lab, web, evidence, rounds, routes, expand, recent, save_data):
    settings = dict(
        WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
        JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0", JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0",
        JOBS_REMINDERS="0", JOBS_BARK="0",
    )
    with TemporaryDirectory(prefix="a3-route-footprint-") as temp, database("c") as db:
        files = Path(temp, "files")
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with candidate(db, files, **settings, **same_origin()) as origin:
            fixture = prepare(origin + "/api", files if recent else None)
            phase(evidence, "browser-start")
            return browser_test(
                origin, "tests/route-footprint.mjs", cwd=ROOT / "web", env=browser_env(lab, "chromium"),
                isolated=True, timeout=360,
                payload=json.dumps(dict(origin=origin, evidence=str(evidence), rounds=rounds,
                                        only=routes, expand=expand, saveData=save_data, public=assets(web), **fixture)),
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("--bundle", help="Frozen release or synthetic bundle within the isolated lab")
    parser.add_argument("--app-sha256")
    parser.add_argument("--manifest-sha256")
    parser.add_argument("--smoke", action="store_true", help="one round")
    parser.add_argument("--recent", action="store_true", help="seed existing replies in the isolated AI directory")
    parser.add_argument("--save-data", action="store_true", help="emulate the browser's data saver preference")
    parser.add_argument("--expand", action="store_true", help="measure user-opened 3D after the default home and Compass samples")
    parser.add_argument("--routes", choices=("login", "home", "board", "notes", "ai", "calendar", "compass"), nargs="+")
    args = parser.parse_args()
    if args.recent and args.routes != ["ai"]:
        parser.error("--recent requires --routes ai")
    if args.save_data and not args.recent:
        parser.error("--save-data requires --recent")
    os.umask(0o077)
    verify_lab()
    if not re.fullmatch(r"route-footprint-[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("Evidence directory must start with route-footprint-")
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    binary = candidate_binary().resolve(strict=True)
    if not any((args.bundle, args.app_sha256, args.manifest_sha256)):
        args.bundle, args.app_sha256, args.manifest_sha256 = "pw321i", BACKEND_SHA, MANIFEST_SHA
        assert binary.parent.name == "opt304"
    elif not (args.bundle and args.app_sha256 and args.manifest_sha256):
        parser.error("--bundle, --app-sha256 and --manifest-sha256 must be specified together")
    assert binary == candidate_binary() and re.fullmatch(r"opt[0-9]+", binary.parent.name)
    web = preview_root(args.bundle)
    app_hash = sha256(binary)
    manifest_hash = sha256(web / ".vite/manifest.json")
    assert app_hash == args.app_sha256 and manifest_hash == args.manifest_sha256
    assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
    evidence = lab / args.evidence
    evidence.mkdir()
    status = 1
    try:
        (evidence / "build.json").write_text(json.dumps(dict(profile=binary.parent.name, bundle=web.name,
            backend_sha256=app_hash, manifest_sha256=manifest_hash, smoke=args.smoke, routes=args.routes,
            expand=args.expand, recent=args.recent, save_data=args.save_data), indent=2) + "\n")
        phase(evidence, "fixture-start")
        status = journey(lab, web, evidence, rounds=1 if args.smoke else 2, routes=args.routes,
                         expand=args.expand, recent=args.recent, save_data=args.save_data)
        phase(evidence, "fixture-cleanup-complete")
    except Exception as error:
        phase(evidence, f"failed-{type(error).__name__}")
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
        phase(evidence, f"finished-{status}")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
