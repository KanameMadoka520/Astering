"""Exercise wellness tools through real Rust conversations and a private model peer.

Run with the synthetic lab and a freshly built candidate:
tools/rewrite/lab run python3 -Bu tools/rewrite/wellness_agent_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/wellness_agent_http.py --heic
"""

from argparse import ArgumentParser
from base64 import b64decode
from contextlib import ExitStack
from datetime import date, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from uuid import uuid4

CHATS = "/ai/conversations"
ENTRIES = "/wellness/entries"
SLEEP = "/wellness/sleep"
LIST = "list_wellness_entries"
SUMMARY = "get_wellness_summary"
LOG = "log_wellness"
UPDATE = "update_wellness_entry"
DELETE = "delete_wellness_entry"
LIST_SLEEP = "list_wellness_sleep"
LOG_SLEEP = "log_wellness_sleep"
UPDATE_SLEEP = "update_wellness_sleep"
DELETE_SLEEP = "delete_wellness_sleep"
TOOLS = {LIST, SUMMARY, LOG, UPDATE, DELETE, LIST_SLEEP, LOG_SLEEP, UPDATE_SLEEP, DELETE_SLEEP}
DENIED = "TOOL_PERMISSION_DENIED"
MISSING = "RESOURCE_UNAVAILABLE"
CONFLICT = "RESOURCE_CONFLICT"
REPLY = "The synthetic wellness request is complete."
PHOTO = "fixture-lunch"


def jpeg_fixture(data):
    # The Main 10 fixture is 96 x 64. Both JPEG encoders emit baseline 8-bit images.
    assert data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9"), "JPEG envelope"
    assert b"\xff\xc0\x00\x11\x08\x00\x40\x00\x60\x03" in data, "JPEG dimensions"
    assert b"Exif\0\0" not in data and b"ftypheix" not in data, "source metadata"


def image_metadata(source):
    jpeg = source.startswith(b"\xff\xd8")
    if jpeg:
        jpeg_fixture(source)
    else:
        assert source.startswith(b"\x89PNG\r\n\x1a\n")
    return {
        "id": sha256(source).hexdigest(),
        "name": PHOTO + (".jpg" if jpeg else ".png"),
        "mime": "image/jpeg" if jpeg else "image/png",
        "size": len(source),
    }


def step(name, arguments, *, visible=True):
    return {"name": name, "arguments": arguments, "visible": visible}


def image_ids(content, prompt, photos):
    text, *images = content
    assert text["type"] == "text" and text["text"].splitlines()[0] == prompt
    sources = [Path("photo" + photo).read_bytes() for photo in photos]
    metadata = [image_metadata(source) for source in sources]
    assert [json.loads(line) for line in text["text"].splitlines()[1:] if line.startswith("{")] == metadata
    for image, file, source in zip(images, metadata, sources, strict=True):
        assert image["type"] == "image_url"
        header, encoded = image["image_url"]["url"].split(",", 1)
        assert header == f"data:{file['mime']};base64"
        assert b64decode(encoded, validate=True) == source, "model bytes differ from conversation download"
    return [file["id"] for file in metadata]


def serve_peer():
    from http.server import ThreadingHTTPServer
    import runpy
    import ssl

    common = runpy.run_path("common")
    expected_models = json.loads(Path("keys").read_text())

    class WellnessAgentPeer(common["Peer"]):
        def do_POST(self):
            scenario = json.loads(Path("mode").read_text())
            try:
                self.respond_to_scenario(scenario)
            except AssertionError as error:
                print("fixture rejected", scenario["label"], str(error), flush=True)
                self.send_error(400)

        def respond_to_scenario(self, scenario):
            assert self.path == "/v1/chat/completions" and self.connection.approved, "HTTPS route"
            assert self.headers["Host"] == common["DOMAIN"] + ":8443", "HTTPS host"
            key = self.headers["Authorization"].removeprefix("Bearer ")
            size = int(self.headers["Content-Length"])
            assert 0 < size < 128 * 1024, "bounded request"
            request = json.loads(self.rfile.read(size))
            assert expected_models.get(key) == request["model"] == scenario["model"], "account model"
            names = {tool["function"]["name"] for tool in request["tools"]}
            assert {"find_tools", "invoke_tool"} <= names and not names & TOOLS, "deferred tool catalog"
            messages = request["messages"]
            user = max(i for i, message in enumerate(messages) if message["role"] == "user")
            content = messages[user]["content"]
            if scenario["photos"]:
                attachments = image_ids(content, scenario["prompt"], scenario["photos"])
            else:
                assert content == scenario["prompt"], "user prompt"
                attachments = []
            rounds = [message for message in messages[user + 1:] if message["role"] == "tool"]
            index, phase = divmod(len(rounds), 2)
            if index == len(scenario["steps"]) and phase == 0:
                self.reply(request, REPLY)
                return
            planned = scenario["steps"][index]
            name = planned["name"]
            call_id = f"{scenario['label']}-{index}"
            if phase == 0:
                call = common["tool_call"](call_id + "-find", "find_tools", {"query": name})
            else:
                assert rounds[-1]["tool_call_id"] == call_id + "-find", "discovery result binding"
                found = json.loads(rounds[-1]["content"])
                assert [tool["name"] for tool in found["tools"]] == ([name] if planned["visible"] else []), name
                if planned["visible"]:
                    assert found["transport"] == "invoke_tool_v1"
                    assert found["tools"][0]["parameters"]["type"] == "object"
                arguments = dict(planned["arguments"])
                if name in {LOG, UPDATE} and attachments and not arguments.keys() & {"attachment_id", "attachment_ids"}:
                    if len(attachments) == 1:
                        arguments["attachment_id"] = attachments[0]
                    else:
                        arguments["attachment_ids"] = attachments
                if name == UPDATE and scenario["label"] == "correct":
                    listing = json.loads(rounds[1]["content"])
                    [water] = [item for item in listing["items"] if item["kind"] == "water"]
                    arguments.update(target(water))
                call = common["tool_call"](call_id + "-invoke", "invoke_tool", {"name": name, "arguments": arguments})
            self.reply(request, "", call)

    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), WellnessAgentPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()


class Chat:
    def __init__(self, journal, model, mode_file, events):
        self.journal = journal
        self.model = model
        self.mode_file = mode_file
        self.events = events
        self.path = CHATS + "/" + journal.json(CHATS, {"title": "Synthetic wellness conversation"}, status=201)["id"]

    def upload(self, upload):
        _, source, mime = upload
        with self.journal.who.post(
            self.journal.base + self.path + "/attachments",
            files={"file": upload},
            allow_redirects=False,
            timeout=14,
        ) as response:
            assert response.status_code == 201, response.status_code
            photo = response.json()
        assert photo["drive_file_id"] > 0 and not photo.get("missing")
        download = self.journal.request(self.path + "/attachments/" + photo["id"])
        body = download.content
        if mime == "image/heic":
            assert source[4:12] == b"ftypheix" and photo["id"] != sha256(source).hexdigest()
            jpeg_fixture(body)
        else:
            assert body == source, "original PNG"
        expected = image_metadata(body)
        assert {k: photo[k] for k in expected} == expected, "upload metadata"
        assert download.headers["Content-Type"] == expected["mime"]
        assert download.headers["ETag"] == f'"{photo["id"]}"'
        # The private model peer checks the actual data URL on every tool round.
        self.mode_file.with_name("photo" + photo["id"]).write_bytes(body)
        return photo["id"]

    def send(self, label, prompt, steps, *, wellness=None, photo=None, photos=None,
             approval="unattended", mode="write", delete=False):
        assert photo is None or photos is None
        photos = [photo] if photo is not None else photos or []
        self.mode_file.write_text(json.dumps({
            "label": label,
            "prompt": prompt,
            "steps": steps,
            "model": self.model,
            "photos": photos,
        }))
        command = {
            "message": prompt,
            "request_id": str(uuid4()),
            "mode": mode,
            "approval": approval,
            "search_mode": "off",
            "allow_delete": delete,
            "timeout_seconds": 30,
        }
        if wellness is not None:
            command["tool_modules"] = {"wellness": wellness}
        if photos:
            command["attachment_ids"] = photos
        turn = self.journal.json(self.path + "/messages", command, status=201)["turns"][-1]
        assert turn["request_id"] == command["request_id"]
        return self.settled(turn["id"])

    def settled(self, turn_id):
        deadline = monotonic() + 35
        while monotonic() < deadline:
            turn = self.journal.json(self.path)["turns"][-1]
            assert turn["id"] == turn_id
            if turn["status"] != "running":
                assert turn["status"] in {"awaiting_approval", "completed"}, (
                    turn["status"], turn["result"].get("error_code"), self.events(),
                )
                return turn
            sleep(0.08)
        raise TimeoutError("Synthetic wellness turn failed to settle")

    def review(self, turn, decision, *, other=None):
        pending = turn["result"]["pending"]
        command = {"turn_id": turn["id"], "operation_id": pending["id"], "decision": decision}
        if other is not None:
            other.json(self.path + "/review", command, status=404)
        self.journal.json(self.path + "/review", command, status=201)
        return self.settled(turn["id"])


def results(turn, name):
    assert turn["status"] == "completed" and turn["result"]["reply"] == REPLY
    return [json.loads(action["result"]) for action in turn["result"]["actions"] if action["tool"] == name]


def failed(turn, name, *expected):
    assert [item["error_code"] for item in results(turn, name)] == list(expected), name


def pending(turn, name):
    assert turn["status"] == "awaiting_approval"
    operation = turn["result"]["pending"]
    assert operation["tool"] == name and operation["status"] == "prepared"
    assert not operation["approved"] and not operation["verified"]
    return operation


def verified(turn, name, *, operation_id=None, deleted=False):
    [receipt] = results(turn, name)
    [operation] = [op for op in turn["result"]["operations"] if op["tool"] == name]
    assert operation["tool"] == name and operation["status"] == "succeeded" and operation["verified"] is True
    assert operation["approved"] is (operation_id is not None)
    if operation_id is not None:
        assert operation["id"] == operation_id
    assert receipt["success"] is True and receipt["verified"] is True and receipt["deleted"] is deleted
    assert receipt["operation_id"] == operation["id"] and receipt["entry_id"] == receipt["entries"][0]["id"]
    return receipt["entries"]


def target(row):
    return {"id": row["id"], "expected_revision": row["revision"]}


def exercise(base, ids, keys, events, mode_file, upload):
    from roundtrip import clients
    from wellness_http import Journal, MODELS, configure, entry, grant, row_ids

    _, owner_session, reader_session = clients(base + "/api", ("mapper", "reader"))
    with ExitStack() as stack:
        nonpublic = [key.encode() for key in keys.values()]
        owner = Journal(base, stack.enter_context(owner_session), nonpublic)
        reader = Journal(base, stack.enter_context(reader_session), nonpublic)
        for username, journal in (("mapper", owner), ("reader", reader)):
            configure(journal, username, keys[username], supports_image=True)
        day = (date.fromisoformat(owner.json("/wellness/settings")["today"]) - timedelta(days=2)).isoformat()
        dates = {"date_from": day, "date_until": day}
        lunch = {
            "kind": "lunch",
            "description": "Fixture rice and greens",
            "water_ml": 375,
            "kcal": 540,
            "local_time": f"{day}T12:04",
        }
        manual = reader.json(ENTRIES, entry("water", day, "08:40", water_ml=200), status=201)
        chat = Chat(owner, MODELS["mapper"], mode_file, events)
        photo = chat.upload(upload)
        reader.request(chat.path + "/attachments/" + photo, status=404)
        turn = chat.send("off", "Please log rice and greens with 375 mL of water.", [
            step(LIST, dates, visible=False),
            step(LOG, lunch, visible=False),
        ], photo=photo)
        failed(turn, LIST, DENIED)
        failed(turn, LOG, DENIED)
        assert not owner.listed("mine", day)

        probe = Chat(owner, MODELS["mapper"], mode_file, events)
        turn = probe.send("wrong-photo", "Try to log lunch with an unavailable photo.", [
            step(LOG, lunch | {"attachment_id": "z" * 64}),
            step(LOG, lunch | {"attachment_id": photo}),
        ], wellness="write")
        failed(turn, LOG, "INVALID_TOOL_ARGUMENTS", MISSING)
        draft = Chat(owner, MODELS["mapper"], mode_file, events)
        assert draft.upload(upload) == photo
        turn = draft.send("draft-photo", "Try to log with a photo I have not sent.", [
            step(LOG, lunch | {"attachment_id": photo}),
        ], wellness="write")
        failed(turn, LOG, MISSING)
        assert not owner.listed("mine", day) and not owner.summary(day, day)
        print("PASS default tool denial, attachment scope and atomic failure", flush=True)

        turn = chat.send("log", "这是午餐：米饭和青菜，约 540 千卡，另外喝了 375 毫升水。请帮我打卡。", [
            step(LOG, lunch),
        ], wellness="write", photo=photo, approval="review")
        operation = pending(turn, LOG)
        assert not owner.listed("mine", day)
        assert json.loads(operation["arguments"]) == lunch | {"attachment_id": photo}
        assert json.loads(operation["after"])["water_ml"] == 375
        written = verified(chat.review(turn, "approve", other=reader), LOG, operation_id=operation["id"])
        assert len(written) == 2
        by_kind = {item["kind"]: item for item in written}
        meal, water = by_kind["lunch"], by_kind["water"]
        assert (meal["description"], meal["kcal"], meal["water_ml"], meal["has_photo"]) == (
            lunch["description"], 540, 0, True,
        )
        assert water["water_ml"] == 375 and water["kcal"] is None and water["has_photo"] is False
        assert {item["local_time"] for item in written} == {lunch["local_time"]}
        diary = owner.listed("mine", day)
        assert row_ids(diary) == row_ids(written) and {row["owner_id"] for row in diary} == {ids["mapper"]}
        assert row_ids(owner.listed("mine", day, category="food")) == {meal["id"]}
        assert row_ids(owner.listed("mine", day, category="water")) == {water["id"]}
        photo_path = f"{ENTRIES}/{meal['id']}/photo"
        picture = owner.request(photo_path)
        assert picture.headers["Content-Type"] == "image/jpeg" and picture.content.startswith(b"\xff\xd8")
        if upload[2] == "image/heic":
            jpeg_fixture(picture.content)
        conditional = {"If-None-Match": picture.headers["ETag"]}
        owner.request(photo_path, headers=conditional, status=304)
        reader.request(photo_path, headers=conditional, status=404)

        owner.request(chat.path, method="DELETE", status=204)
        owner.request(chat.path, status=404)
        owner.request(chat.path + "/attachments/" + photo, status=404)
        assert owner.listed("mine", day) == diary and owner.request(photo_path).content == picture.content
        print("PASS", upload[2], "model input, approved meal, water and photo after deleting the source conversation",
              flush=True)

        turn = probe.send("read", "What did I eat and drink that day?", [
            step(LIST, dates),
            step(SUMMARY, dates),
            step(LOG, lunch, visible=False),
        ], wellness="write", mode="read")
        [listing] = results(turn, LIST)
        assert row_ids(listing["items"]) == row_ids(written)
        [summary] = results(turn, SUMMARY)
        assert summary["days"] == owner.summary(day, day)
        totals = summary["totals"]
        assert (totals["water_ml"], totals["water_count"], totals["meal_count"], totals["kcal_low"]) == (375, 1, 1, 540)
        failed(turn, LOG, DENIED)

        grant(owner, ids["reader"], "reader", False)
        assert row_ids(reader.listed("shared", day, ids["mapper"])) == row_ids(written)
        reader_chat = Chat(reader, MODELS["reader"], mode_file, events)
        turn = reader_chat.send("other-owner", "Try to read, change and delete entries in the shared journal.", [
            step(LIST, dates),
            step(LIST, {"id": meal["id"]}),
            step(UPDATE, target(meal) | {"description": "Reader cannot change this"}),
            step(DELETE, target(water)),
        ], wellness="write", delete=True)
        listing, hidden = results(turn, LIST)
        assert row_ids(listing["items"]) == {manual["id"]}
        assert hidden["error_code"] == MISSING
        failed(turn, UPDATE, MISSING)
        failed(turn, DELETE, MISSING)
        assert owner.listed("mine", day) == diary
        print("PASS date reads, global read-only mode and journal owner scope", flush=True)

        change = target(water) | {"water_ml": 480}
        turn = probe.send("correct", "Actually, I drank 480 mL with lunch. Please correct the water entry.", [
            step(LIST, dates),
            step(UPDATE, {"water_ml": 480}),
        ], wellness="write")
        [changed] = verified(turn, UPDATE)
        assert (changed["id"], changed["revision"], changed["water_ml"]) == (water["id"], water["revision"] + 1, 480)
        turn = probe.send("stale", "Try a correction using the earlier revision.", [
            step(UPDATE, change | {"water_ml": 610}),
        ], wellness="write")
        failed(turn, UPDATE, CONFLICT)
        assert owner.summary(day, day)[0]["water_ml"] == 480

        turn = probe.send("delete-blocked", "Remove my water entry.", [
            step(DELETE, target(changed), visible=False),
        ], wellness="write")
        failed(turn, DELETE, DENIED)
        for decision in ("reject", "approve"):
            turn = probe.send("delete-" + decision, "Remove my corrected water entry after this review.", [
                step(DELETE, target(changed)),
            ], wellness="write", approval="review", delete=True)
            operation = pending(turn, DELETE)
            assert owner.summary(day, day)[0]["water_ml"] == 480
            finished = probe.review(turn, decision)
            if decision == "reject":
                failed(finished, DELETE, DENIED)
                assert owner.summary(day, day)[0]["water_ml"] == 480
            else:
                assert verified(finished, DELETE, operation_id=operation["id"], deleted=True) == [changed]
        assert row_ids(owner.listed("mine", day)) == {meal["id"]}
        assert owner.summary(day, day)[0]["water_ml"] == 0
        assert owner.request(photo_path).content == picture.content
        assert reader.summary(day, day)[0]["water_ml"] == 200
        print("PASS versioned correction, stale revision, deletion permission, and both review decisions", flush=True)

        exercise_gallery(
            Chat(owner, MODELS["mapper"], mode_file, events), reader_chat, day,
        )
        exercise_sleep(
            Chat(owner, MODELS["mapper"], mode_file, events),
            Chat(reader, MODELS["reader"], mode_file, events),
        )


def exercise_gallery(chat, reader, day):
    from wellness_http import distinct_photo

    def upload(target_chat, n):
        return target_chat.upload((PHOTO + ".png", distinct_photo(n), "image/png"))

    def photo_width(data):
        start = data.index(b"\xff\xc0")
        return int.from_bytes(data[start + 7:start + 9], "big")

    def meal_photos(meal):
        path = f"{ENTRIES}/{meal['id']}/photo"
        chunks = [
            chat.journal.request(path, params={"photo_id": photo}).content
            for photo in meal["photo_ids"]
        ]
        assert chat.journal.request(path).content == chunks[0]
        return chunks

    fields = {"kind": "dinner", "local_time": f"{day}T18:12"}
    sent = [upload(chat, n) for n in range(3)]
    ordered = [sent[2], sent[0], sent[1]]
    foreign = upload(reader, 6)
    reader.send("gallery-other-owner", "Here is my own picture.", [], photo=foreign)
    before = chat.journal.listed("mine", day)

    turn = chat.send("gallery", "这三张照片是同一餐，请一起打卡。", [
        step(LOG, fields | {"attachment_ids": ordered}),
    ], wellness="write", photos=sent, approval="review")
    approval = pending(turn, LOG)
    planned = json.loads(approval["after"])
    assert planned["attachment_ids"] == ordered and planned["photo_count"] == 3
    assert chat.journal.listed("mine", day) == before
    [receipt] = verified(chat.review(turn, "approve", other=reader.journal), LOG, operation_id=approval["id"])
    assert receipt["photo_count"] == 3 and receipt["has_photo"] and receipt["description"] == ""
    saved = next(row for row in chat.journal.listed("mine", day) if row["id"] == receipt["id"])
    assert len(saved["photo_ids"]) == 3
    originals = meal_photos(saved)
    assert [photo_width(data) for data in originals] == [10, 8, 9]
    for photo, original in zip(saved["photo_ids"], originals, strict=True):
        response = reader.journal.request(f"{ENTRIES}/{saved['id']}/photo", params={"photo_id": photo})
        assert response.content == original

    turn = chat.send("gallery-rejected", "Check unavailable and ambiguous photo choices.", [
        step(UPDATE, target(receipt) | {"attachment_ids": [sent[0], foreign]}),
        step(UPDATE, target(receipt) | {"attachment_ids": [sent[0], sent[0]]}),
        step(UPDATE, target(receipt) | {"attachment_ids": ordered, "attachment_id": sent[0]}),
        step(UPDATE, target(receipt) | {"attachment_ids": ordered, "clear_photo": True}),
    ], wellness="write")
    failed(turn, UPDATE, MISSING, *(["INVALID_TOOL_ARGUMENTS"] * 3))
    assert saved == next(row for row in chat.journal.listed("mine", day) if row["id"] == receipt["id"])

    replacement = [upload(chat, n) for n in (4, 5)]
    turn = chat.send("gallery-replace", "用这两张替换餐食记录前两张照片。", [
        step(UPDATE, target(receipt)),
    ], photos=replacement, wellness="write")
    [receipt] = verified(turn, UPDATE)
    updated = next(row for row in chat.journal.listed("mine", day) if row["id"] == receipt["id"])
    assert receipt["photo_count"] == len(updated["photo_ids"]) == 3
    assert updated["photo_ids"][2] == saved["photo_ids"][2]
    assert updated["photo_ids"][:2] != saved["photo_ids"][:2]
    assert [photo_width(data) for data in meal_photos(updated)] == [12, 13, 9]

    chat.journal.request(chat.path, method="DELETE", status=204)
    assert [photo_width(data) for data in meal_photos(updated)] == [12, 13, 9]
    print("PASS ordered and approved photos for one meal, unauthorized sources and partial replacement", flush=True)


def exercise_sleep(owner, reader):
    night, morning = "2025-02-13", "2025-02-14"
    dates = {"date_from": night, "date_until": morning}
    period = {"start": night, "end": morning}
    sleep_record = {
        "kind": "night",
        "start_local": f"{night}T23:15",
        "end_local": f"{morning}T06:45",
        "quality": 4,
        "description": "Synthetic overnight rest",
    }
    turn = owner.send("sleep-log", "请补记 2025 年 2 月 13 日 23:15 到次日 06:45 的睡眠，质量四分。", [
        step(LOG_SLEEP, sleep_record),
    ], wellness="write", approval="review")
    operation = pending(turn, LOG_SLEEP)
    assert owner.journal.json(SLEEP, params=period)["items"] == []
    [record] = verified(owner.review(turn, "approve", other=reader.journal), LOG_SLEEP, operation_id=operation["id"])
    assert all(record[key] == value for key, value in sleep_record.items())
    assert record["local_day"] == morning and record["duration_minutes"] == 450
    feed = owner.journal.json(SLEEP, params=period)
    assert feed["items"] == [record]
    assert feed["days"] == [{
        "day": morning,
        "duration_minutes": 450,
        "night_minutes": 450,
        "nap_minutes": 0,
        "count": 1,
        "quality": 4,
    }]
    assert owner.journal.json(SLEEP, params={"start": night, "end": night})["items"] == []
    assert reader.journal.json(SLEEP, params=period)["items"] == []

    turn = owner.send("sleep-duplicate", "Log the same overnight sleep again.", [
        step(LOG_SLEEP, sleep_record),
    ], wellness="write")
    failed(turn, LOG_SLEEP, CONFLICT)
    assert owner.journal.json(SLEEP, params=period) == feed
    turn = owner.send("sleep-read", "What sleep did I record from February 13 to 14?", [
        step(LIST_SLEEP, dates),
        step(LOG_SLEEP, sleep_record, visible=False),
    ], wellness="read")
    [listing] = results(turn, LIST_SLEEP)
    assert listing["items"] == [record]
    failed(turn, LOG_SLEEP, DENIED)

    manual = sleep_record | {"client_id": str(uuid4()), "description": "Reader's manual overnight rest"}
    saved = reader.journal.json(SLEEP, manual, status=201)
    overlap = reader.journal.json(SLEEP, manual | {"client_id": str(uuid4())}, status=409)
    assert overlap["detail"] == "wellness_sleep_overlap"
    [peer_record] = reader.journal.json(SLEEP, params=period)["items"]
    assert peer_record["id"] == saved["id"] and peer_record["id"] != record["id"]
    assert peer_record["description"] == manual["description"]
    turn = reader.send("sleep-private", "Try to view or change the shared person's overnight rest.", [
        step(LIST_SLEEP, dates),
        step(LIST_SLEEP, {"id": record["id"]}),
        step(UPDATE_SLEEP, target(record) | {"quality": 1}),
        step(DELETE_SLEEP, target(record)),
    ], wellness="write", delete=True)
    listing, hidden = results(turn, LIST_SLEEP)
    assert listing["items"] == [peer_record] and hidden["error_code"] == MISSING
    failed(turn, UPDATE_SLEEP, MISSING)
    failed(turn, DELETE_SLEEP, MISSING)
    assert owner.journal.json(SLEEP, params=period) == feed
    print("PASS overnight sleep, overlap rejection, manual entry and private read/write scope", flush=True)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--heic", action="store_true", help="upload a Main 10 HEIC lunch photo instead of PNG")
    args = parser.parse_args()

    from archive_http import cli
    from private_fixture import private_peer
    from private_models import DOMAIN
    from restore import database, dump, restore, verify_lab
    from traffic_http import candidate, sql
    from wellness_http import MODELS, PNG, pins

    os.umask(0o077)
    verify_lab()
    upload = (PHOTO + ".png", PNG, "image/png")
    if args.heic:
        fixtures = Path(__file__).resolve().parents[2] / "server/crates/conversations/tests/fixtures/camera"
        upload = (PHOTO + ".HEIC", (fixtures / "sample10.heic").read_bytes(), "image/heic")
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        snapshot = root / "reference"
        restore(db, snapshot, dump("reference", snapshot))
        cli(db, root, "migrate", "up")
        ids = {
            username: int(sql(db, "SELECT id FROM users WHERE username='" + username + "'"))
            for username in MODELS
        }
        keys = {username: "lab-agent-wellness-" + token_hex(24) for username in MODELS}
        peer_code = 'from runpy import run_path\nrun_path("scenario")["serve_peer"]()\n'
        documents = {
            "scenario": Path(__file__).read_bytes(),
            "common": Path(__file__).with_name("providers").joinpath("arona_peer.py").read_bytes(),
            "keys": json.dumps({key: MODELS[username] for username, key in keys.items()}).encode(),
            "token": b"unused",
        }
        with private_peer(root, DOMAIN, peer_code, documents) as (host, events, mode_file):
            files = root / "files"
            files.mkdir()
            with candidate(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps(pins(root, host, ids))) as base:
                exercise(base, ids, keys, events, mode_file, upload)


if __name__ == "__main__":
    main()
