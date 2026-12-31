"""Use the isolated wellness peer to exercise a real browser's HEIC meal + water approval."""

from argparse import ArgumentParser
from datetime import date, timedelta
import json
import os
from pathlib import Path
from secrets import token_hex
from select import select
import subprocess
from tempfile import TemporaryDirectory
from uuid import UUID

from archive_http import cli
from browser_env import browser_env
from private_fixture import private_peer
from private_models import DOMAIN
from private_models_ui import same_origin
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql
from wellness_agent_http import (
    CHATS, ENTRIES, LOG, PHOTO, REPLY, image_metadata, jpeg_fixture, pending, step, verified,
)
from wellness_http import CONNECTION, MODELS, SETTINGS, Journal, configure, pins, row_ids


def exercise(args, lab, site, owner, mode, owner_id):
    day = (date.fromisoformat(owner.json(SETTINGS)["today"]) - timedelta(days=8)).isoformat()
    assert not owner.listed("mine", day)
    lunch = dict(kind="lunch", description="米饭、香煎豆腐和青菜", water_ml=375,
                 kcal=540, local_time=day + "T12:04")
    prompt = f"请帮我记录 {day} 的打卡，12:04 午餐吃了米饭、香煎豆腐和青菜，约 540 千卡，另喝水 375 毫升。请附上这张照片。"
    mode.write_text(json.dumps(dict(label="browser", prompt=prompt, steps=[step(LOG, lunch)],
                                    model=MODELS["mapper"], photos=[""])))
    payload = dict(site=site, password=os.environ["LAB_LOGIN"], width=args.width, day=day,
                   evidence=str(args.output), prompt=prompt, photo=PHOTO, reply=REPLY,
                   connection=CONNECTION, model=MODELS["mapper"], description=lunch["description"])

    # The browser performs every write. Check the actual server state at the
    # two checkpoints before allowing the browser to send or approve.
    with subprocess.Popen(
        ["node", "tests/wellness-chat.mjs"], cwd=ROOT / "web", env=browser_env(lab, "chromium"),
        text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
    ) as browser:
        def checkpoint(stage, data):
            print(json.dumps(data), file=browser.stdin, flush=True)
            if not select([browser.stdout], [], [], 65)[0]:
                raise TimeoutError("Waiting for " + stage)
            line = browser.stdout.readline()
            assert line, "Browser closed before " + stage
            message = json.loads(line)
            assert message["stage"] == stage
            return message

        try:
            draft = checkpoint("uploaded", payload)
            chat = CHATS + "/" + str(UUID(draft["chat"]))
            state = owner.json(chat)
            assert not state.get("turns")
            [photo] = state["draft_attachments"]
            assert photo["id"] == draft["attachment"] and photo["drive_file_id"] > 0
            jpeg = owner.request(chat + "/attachments/" + photo["id"]).content
            jpeg_fixture(jpeg)
            assert image_metadata(jpeg).items() <= photo.items()
            # The existing peer verifies the image data URL byte for byte on every round.
            mode.with_name("photo").write_bytes(jpeg)
            print("PASS uploaded a Main 10 HEIC, saved a JPEG, no unsolicited turn")
            checkpoint("review", {"ok": True})
            [turn] = owner.json(chat)["turns"]
            operation = pending(turn, LOG)
            assert json.loads(operation["arguments"]) == lunch | {"attachment_id": photo["id"]}
            assert not owner.listed("mine", day) and not owner.summary(day, day)
            print("PASS proposal bound to the sent photo and diary unchanged before approval")
            print(json.dumps({"turn": turn["id"], "operation": operation["id"]}), file=browser.stdin, flush=True)
            assert browser.wait(timeout=65) == 0
        finally:
            if browser.poll() is None:
                browser.kill()

    [completed] = owner.json(chat)["turns"]
    assert completed["id"] == turn["id"]
    entries = verified(completed, LOG, operation_id=operation["id"])
    records = owner.listed("mine", day)
    assert len(entries) == len(records) == 2 and row_ids(entries) == row_ids(records)
    assert {row["owner_id"] for row in records} == {owner_id}
    assert {row["local_time"] for row in entries} == {lunch["local_time"]}
    by_kind = {item["kind"]: item for item in records}
    meal, water = by_kind["lunch"], by_kind["water"]
    assert meal["has_photo"] and meal["description"] == lunch["description"] and meal["kcal"] == 540
    assert not water["has_photo"] and water["water_ml"] == 375
    jpeg_fixture(owner.request(f"{ENTRIES}/{meal['id']}/photo").content)
    print("PASS approved operation, verified receipt and two matching persisted records")


def run(args, lab):
    with database("a") as db, TemporaryDirectory(dir=lab) as work:
        root = Path(work)
        pg, files = root / "pg", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        cli(db, files, "migrate", "up")
        sql(db, "UPDATE users SET timezone='Asia/Shanghai', language='zh-CN', name='清野' WHERE username='mapper'")
        ids = {n: int(sql(db, "SELECT id FROM users WHERE username='" + n + "'")) for n in MODELS}
        key = "synthetic-" + token_hex(24)
        program = 'from runpy import run_path\nrun_path("scenario")["serve_peer"]()\n'
        docs = {
            "scenario": Path(__file__).with_name("wellness_agent_http.py").read_bytes(),
            "common": Path(__file__).with_name("providers").joinpath("arona_peer.py").read_bytes(),
            "keys": json.dumps({key: MODELS["mapper"]}).encode(),
            "token": b"unused",
        }
        with private_peer(root, DOMAIN, program, docs) as (host, events, mode):
            with candidate(db, files, WEB_ROOT=str(args.web), **same_origin(),
                           MODEL_PRIVATE_UPSTREAMS=json.dumps(pins(root, host, ids))) as site:
                _, session = clients(site + "/api", ("mapper",))
                with session:
                    owner = Journal(site, session, [key.encode()])
                    # No default model. The user must choose the vision-capable connection.
                    configure(owner, "mapper", key, True, assistant=False)
                    try:
                        exercise(args, lab, site, owner, mode, ids["mapper"])
                    finally:
                        if events() != ["ready"]:
                            print("Unexpected fixture events", events())
                    assert events() == ["ready"]


if __name__ == "__main__":
    os.umask(0o077)
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--width", type=int, default=1366)
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    args.web = args.web.resolve(strict=True)
    assert args.web == ROOT / "web/dist" or args.web.is_relative_to(lab)
    assert (args.web / ".vite/manifest.json").is_file()
    args.output = args.output.resolve()
    assert args.output.is_relative_to(lab)
    args.output.mkdir()
    run(args, lab)
