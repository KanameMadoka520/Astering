"""Record an isolated board edit and permission change with the real Arona runtime."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import secrets
import signal
from tempfile import TemporaryDirectory

from account_flow import terminate
from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate

FIXTURES = Path(__file__).parent
CONNECTION = "arona-board-review"
TITLE = "复核北塔外壳"
REVISED = "复核北塔防水接缝"
DENIED = "取消北塔复核"
PROMPTS = [
    f"请把当前看板的「{TITLE}」改名为「{REVISED}」。",
    f"请再把「{REVISED}」改名为「{DENIED}」。",
]
CHECKPOINTS = [
    "ready", "task rename proposed", "task rename verified",
    "task rename proposed", "task rename denied",
]


def run_width(web, evidence, width, record):
    config = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true",
                  MAILER_ENABLED="false", WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="a3-arona-board-video-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        editor, owner = [signup(), signup()]
        with candidate(db, files, **config) as start:
            for user in (editor, owner):
                user["uid"] = call(start + "/api", "/register", 201, data=user)["id"]
        secret = secrets.token_hex(32)
        common = (FIXTURES / "providers/arona_peer.py").read_bytes()
        peer = (FIXTURES / "arona_board_video_peer.py").read_text()
        scenario = dict(prompts=PROMPTS, titles=[REVISED, DENIED])
        documents = dict(token=secret.encode(), common=common, scenario=json.dumps(scenario).encode())
        with private_peer(work, DOMAIN, peer, documents) as (host, events, mode):
            connection = dict(id=CONNECTION, name="观测站助手", model="arona-lab", kind="chat",
                              protocol="openai-chat", base_url=BASE, api_key=secret)
            upstream = dict(user_id=editor["uid"], connection_id=CONNECTION, protocol=connection["protocol"],
                            base_url=BASE, address=host, ca_pem=(work / "ca.crt").read_text())
            with candidate(db, files, **config, **same_origin(), MODEL_PRIVATE_UPSTREAMS=json.dumps([upstream])) as base:
                def token(user):
                    credentials = {field: user[field] for field in ("username", "password")}
                    return call(base + "/api", "/login", data=credentials)["token"]

                actor_token = token(editor)
                owner_token = token(owner)
                call(base + "/api", "/ai/settings", token=actor_token,
                     data=dict(connections=[connection], assistant=CONNECTION))
                project = call(base + "/api", "/projects", 201, token=owner_token, data=dict(title="星桥观测站"))
                membership = f"/projects/{project['id']}/users"
                call(base + "/api", membership, 201, token=owner_token,
                     data=dict(username=editor["username"], permission=1))
                titles = [
                    "清点备用电池", "整理巡检路线", "检查主控室照明", "补录风向仪数据",
                    "签收防水材料", "备份夜间观测数据", "核查东侧支架", "整理天气记录",
                    "校准雨量计", "预约登塔时段", TITLE, "更新值班手册",
                    "检查南门电源", "联系工程组", "汇总本周巡查结果", "准备交接会议",
                ]
                tasks = [
                    call(base + "/api", f"/projects/{project['id']}/tasks", 201,
                         token=owner_token, data=dict(title=title))
                    for title in titles
                ]
                task = tasks[titles.index(TITLE)]
                # The read-only peer fixture mount sees the file update after setup.
                (mode.parent / "target").write_text(json.dumps(dict(project=project["id"], task=task["id"])))
                prefs = "/ai/preferences"
                revision = call(base + "/api", prefs, token=actor_token)["revision"]
                call(base + "/api", prefs, token=actor_token, data=dict(
                    revision=revision, default_profile="custom-board-video",
                    profiles=[dict(id="custom-board-video", name="看板变更需审核", options=dict(
                        connection_id=CONNECTION, mode="write", approval="review", search_mode="off",
                        tool_modules=dict(notes="off", compass="off", project_tasks="write"),
                        write_project_ids=[project["id"]], max_rounds=9, max_operations=8,
                        timeout_seconds=60,
                    ))],
                ))
                chats = [
                    call(base + "/api", "/ai/conversations", 201, token=actor_token, data=dict(title=title))
                    for title in ("北塔巡检变更", "复核安排变更")
                ]
                payload = dict(
                    base=base, users=[editor, owner], evidence=str(evidence), engine="chromium", width=width,
                    record=record, mode=str(mode), project=project, task=task, chats=chats, prompts=PROMPTS,
                    titles=[TITLE, REVISED, DENIED],
                )
                try:
                    rc = browser_test(base, "tests/arona-board-video.mjs", cwd=ROOT / "web",
                                      env=browser_env(evidence.parent.parent, "chromium"),
                                      isolated=True, timeout=100, payload=json.dumps(payload))
                finally:
                    print(f"{width} private model checkpoints:", ", ".join(events()), flush=True)
                if rc:
                    raise SystemExit(rc)
                assert events() == CHECKPOINTS


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("evidence")
    parser.add_argument("--width", type=int, action="append", choices=(1366, 390, 320))
    parser.add_argument("--smoke", action="store_true", help="skip recording and pauses")
    args = parser.parse_args()
    widths = args.width or [1366, 390, 320]
    if len(widths) != len(set(widths)):
        parser.error("each width may be supplied once")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    manifest = web / ".vite/manifest.json"
    assert web != lab and web.is_relative_to(lab) and manifest.is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert re.fullmatch(r"arona-board-video-[a-zA-Z0-9-]+", args.evidence)
    binary = candidate_binary().resolve(strict=True)
    assert binary.parent.name.startswith("opt"), "An optimized candidate is needed for the recording"
    available = int(next(line.split()[1] for line in Path("/proc/meminfo").read_text().splitlines()
                         if line.startswith("MemAvailable:")))
    assert available >= 5 * 1024 * 1024, "Recording requires at least 5 GiB available memory"
    evidence = lab / args.evidence
    evidence.mkdir()
    witness = dict(profile=binary.parent.name, web=web.name, widths=widths, record=not args.smoke)
    for name, path in (("app_sha256", binary), ("manifest_sha256", manifest)):
        with path.open("rb") as source:
            witness[name] = file_digest(source, "sha256").hexdigest()
    (evidence / "build.json").write_text(json.dumps(witness, indent=2) + "\n")

    status = 1
    try:
        for width in widths:
            width_dir = evidence / str(width)
            width_dir.mkdir()
            run_width(web, width_dir, width, not args.smoke)
        status = 0
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
