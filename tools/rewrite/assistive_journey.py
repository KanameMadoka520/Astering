"""One disposable account uses notes, navigation, a manual receipt and chat on a shaped link."""

import argparse
from datetime import datetime, timezone
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal
from tempfile import TemporaryDirectory

from archive_http import cli
from automation_receipt_navigation import make_plan, observer, verify_rows
from browser_bandwidth import Link
from browser_env import browser_env
from browser_loopback import browser_test
from conversation_scale import turn
from drive_flow import terminate
from entry_contract import call, signup
from history_window_http import seed
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from storage_conversations import Corpus, chat
from traffic_http import candidate, sql

TITLE = "望远镜校准手记"
OPENING = "合成记录：核对主镜。"
TAIL = "复查观测站的音频记录。"
PLAN = "复核观测计划"
CHAT = "校准记录的讨论"
IMAGE = "![](https://example.invalid/fixture.png)"


def sha(path):
    with path.open("rb") as file:
        return file_digest(file, "sha256").hexdigest()


def assets(web, fault):
    entries = json.loads((web / ".vite/manifest.json").read_bytes())
    main = "src/conversations/Conversations.svelte"
    # The Automation UI already shares the main API module. Select a
    # dependency exclusive to the pages not yet visited at the first fault.
    seen = set()

    def include(key):
        if key in seen:
            return
        seen.add(key)
        for dependency in entries[key].get("imports", ()):
            include(dependency)

    for name in ("index.html", "src/notes/Notes.svelte", "src/automations/Automations.svelte",
                 "src/speech/Panel.svelte", "src/calendar/Calendar.svelte"):
        include(name)
    assert main not in seen
    include(main)
    if fault == "renderer":
        target = entries["src/conversations/RichMessage.svelte"]["file"]
    elif fault == "format":
        rich = entries["src/conversations/RichMessage.svelte"]
        target, = (entries[k]["file"] for k in rich["imports"] if entries[k]["file"].startswith("assets/markdown-"))
    elif fault in ("dependency", "preview"):
        renderer = "src/conversations/Message.svelte"
        assert renderer not in seen and entries[renderer]["isDynamicEntry"]
        assert not any(renderer in entry.get("imports", ()) for entry in entries.values())
        target = entries[renderer]["file"]
    else:
        target = entries[main]["file"]
    sample, = (web / "assets").glob("scene-01-*.webp")
    assert re.fullmatch(r"assets/[\w.-]+\.js", target) and (web / target).is_file()
    return dict(blocked="/" + target, sample="/" + str(sample.relative_to(web)),
                sampleBytes=sample.stat().st_size, sampleSha=sha(sample))


def verify(api, db, owner, other, note, path, result):
    actor = observer(api, owner)
    outsider = observer(api, other)
    record = "/notes/" + str(note["id"])
    current = call(api, record, token=actor)
    assert current["title"] == TITLE and current["segment_count"] == 1
    assert current["content"].count(TAIL) == 1 and current["content"].count(OPENING) == 1
    segments = call(api, record + "/segments", token=actor)
    item, = segments["items"]
    assert item["text"] == TAIL and item["id"] == result["segment"]["id"]
    assert item["client_id"] == result["segment"]["clientId"]
    call(api, record, 404, token=outsider)
    call(api, record + "/segments", 404, token=outsider)
    run = result["run"]
    body = dict(request_id=run["requestId"], plan_revision=run["revision"])
    call(api, path + "/runs", 404, token=outsider)
    call(api, path + "/run", 404, token=outsider, data=body)
    same = call(api, path + "/run", 201, token=actor, data=body)
    assert same["id"] == run["runId"] and same["automation_revision"] == run["revision"]
    ledger = call(api, path + "/runs", token=actor)
    assert ledger["total"] == 1 and ledger["items"][0]["id"] == same["id"]
    verify_rows(ledger["items"])
    schedule = call(api, path, token=actor)
    assert not schedule["enabled"] and schedule["next_run"] is None
    assert int(sql(db, "SELECT count(*) FROM notifications WHERE name = 'ai.automation'")) == 0
    chats = call(api, "/ai/conversations", token=actor)
    assert chats["total"] == 1 and chats["items"][0]["title"] == CHAT
    if result["fault"] != "entry":
        saved = call(api, "/ai/conversations/" + chat(2), token=actor)
        expected = IMAGE if result["fault"] == "empty-image" else "高程复核 00002"
        assert len(saved["turns"]) == 1 and expected in saved["turns"][0]["result"]["reply"]
        assert saved["unread"] is False
    assert call(api, "/ai/conversations", token=outsider)["total"] == 0
    print("PASS restarted server: one segment, one article append, same single manual receipt, "
          "no notifications, one original conversation, unrelated account denied", flush=True)


def run(lab, web, args, folder, facts):
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0",
                    JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0")
    link = Link() if args.weak else Link(bytes_per_second=None, one_way_delay=0)
    with TemporaryDirectory(prefix="a3-assistive-") as temp, database("b") as db:
        files = Path(temp, "files")
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        owner = dict(signup(), language="zh-CN")
        other = dict(signup(), language="zh-CN")
        with candidate(db, files, **settings, **same_origin()) as origin:
            api = origin + "/api"
            uid = call(api, "/register", 201, data=owner)["id"]
            call(api, "/register", 201, data=other)
            actor = observer(api, owner)
            note = call(api, "/notes", 201, token=actor, data=dict(title=TITLE, content=OPENING))
            if args.fault != "entry":
                fixture = turn(2, 1, datetime(2026, 12, 29, 0, 1, tzinfo=timezone.utc))
                if args.fault == "empty-image":
                    fixture["result"]["reply"] = IMAGE
                    fixture["result"]["steps"] = []
                seed(Corpus(files, uid), 2, 1, title=CHAT, turns=[fixture])
                existing = call(api, "/ai/conversations", token=actor)["items"]
                assert len(existing) == 1 and existing[0]["unread"] and existing[0]["latest_reply_id"]
            else:
                call(api, "/ai/conversations", 201, token=actor, data=dict(title=CHAT))
            path = make_plan(api, actor, PLAN)
            payload = dict(origin=origin, evidence=str(folder), planId=path.split("/")[-1],
                           noteId=note["id"], title=TITLE, opening=OPENING, tail=TAIL, chat=CHAT, chatId=chat(2),
                           login={key: owner[key] for key in ("username", "password")}, **facts)
            status = browser_test(
                origin, "tests/assistive-journey.mjs", cwd=ROOT / "web", env=browser_env(lab, args.engine),
                payload=json.dumps(payload), isolated=True, timeout=165, link=link,
            )
            (folder / "browser.exit").write_text(f"{status}\n")
            if status:
                raise SystemExit(status)
        result = json.loads((folder / "journey.json").read_bytes())
        with candidate(db, files, **settings, **same_origin()) as origin:
            verify(origin + "/api", db, owner, other, note, path, result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), required=True)
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--width", type=int, choices=(320, 390, 1366), required=True)
    parser.add_argument("--fault", choices=("entry", "dependency", "preview", "renderer", "format", "empty-image"), required=True)
    parser.add_argument("--weak", action="store_true")
    parser.add_argument("--full-timing", action="store_true",
                        help="leave no free slot in the browser's native resource timing buffer")
    args = parser.parse_args()
    os.umask(0o077)
    assert re.fullmatch("assistive-journey-[a-z0-9-]{1,60}", args.name)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = preview_root(args.bundle)
    folder = lab / args.name
    folder.mkdir()
    facts = dict(engine=args.engine, width=args.width, weak=args.weak, fault=args.fault, fullTiming=args.full_timing,
                 binary=sha(candidate_binary()), manifest=sha(web / ".vite/manifest.json"),
                 **assets(web, args.fault))
    (folder / "build.json").write_text(json.dumps(facts, indent=2) + "\n")
    print(facts["engine"], facts["width"], facts["fault"], facts["binary"], facts["manifest"], flush=True)
    status = 1
    try:
        run(lab, web, args, folder, facts)
        status = 0
    finally:
        (folder / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    main()
