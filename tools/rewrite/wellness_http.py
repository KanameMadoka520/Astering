"""Exercise the wellness journal with real HTTP, PostgreSQL and an internal model peer.

Run with an existing synthetic lab and a freshly built candidate:
tools/rewrite/lab run python3 -Bu tools/rewrite/wellness_http.py
"""

from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import date, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
from secrets import token_hex
from struct import pack
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from uuid import UUID, uuid4
from zlib import compress, crc32

import requests

from archive_http import cli
from private_fixture import private_peer
from private_models import BASE, DOMAIN, MOCK
from restore import database, drive, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

ROOT = "/wellness"
SETTINGS = ROOT + "/settings"
ENTRIES = ROOT + "/entries"
COMMENTS = ROOT + "/comments"
PHOTO_UPLOADS = ROOT + "/photo-uploads"
CONNECTION = "journal"
MODELS = {"mapper": "lab-wellness-owner", "reader": "lab-wellness-reader"}
OWNER_PREFERENCE = "Synthetic owner preference marker"
READER_PREFERENCE = "Synthetic reader preference marker"
PNG = drive["png"]()

PEER = r"""
from http.server import HTTPServer
from pathlib import Path
from base64 import b64decode
from hashlib import sha256
import json
import runpy
import ssl
import time

common = runpy.run_path("common")
credentials = json.loads(Path("keys").read_text())


class WellnessPeer(common["Peer"]):
    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        assert self.headers["Host"] == "models.example.invalid:8443"
        assert self.connection.approved
        key = self.headers["Authorization"].removeprefix("Bearer ")
        side, model, preference, language = credentials[key]
        length = int(self.headers["Content-Length"])
        assert 0 < length < 128 * 1024
        request = json.loads(self.rfile.read(length))
        assert request["model"] == model
        assert not request.get("tools")
        system, user = request["messages"]
        assert system["role"] == "system" and user["role"] == "user"
        assert "calorie_range" in system["content"] or any(
            name in system["content"] for name in ("Photo batch", "Meal synthesis")
        )
        instructions = system["content"]
        second_look = "Second look" in instructions
        photo_batch = "Photo batch" in instructions
        synthesis = "Meal synthesis" in instructions
        mode_file = Path("mode")
        mode = mode_file.read_text()
        scenario, *expected_pictures = mode.split()
        grouped = scenario.startswith("batch-") or photo_batch or synthesis
        if not grouped:
            print(("second look " if second_look else "analysis ") + side)
        content = user["content"]
        pictures = []
        if isinstance(content, list):
            assert side == "owner" or mode == "second-look-unknown-hold"
            text, *images = content
            assert text["type"] == "text" and images
            for image in images:
                assert image["type"] == "image_url"
                header, data = image["image_url"]["url"].split(",", 1)
                assert header == "data:image/jpeg;base64"
                decoded = b64decode(data, validate=True)
                assert decoded.startswith(bytes.fromhex("ffd8ff")) and decoded.endswith(bytes.fromhex("ffd9"))
                pictures.append(decoded)
            content = text["text"]
        meal = json.loads(content)
        if grouped:
            assert side == "owner" and not second_look
            result = self.grouped_result(key, meal, pictures, photo_batch, synthesis, scenario, expected_pictures)
            if result is None:
                return
        else:
            assert len(pictures) <= 1
            if second_look:
                assert pictures and self.server.last_photo == (key, pictures)
            elif pictures:
                self.server.last_photo = key, pictures
            result = self.single_result(side, meal, language, preference, bool(pictures), second_look, mode)
        output = json.dumps(result)
        message = {"role": "assistant", "content": output}
        if request.get("stream"):
            self.respond([
                {"model": model, "choices": [{"index": 0, "delta": message}]},
                {"model": model, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
            ], True)
        else:
            self.respond({"model": model, "choices": [{"message": message, "finish_reason": "stop"}]})

    def single_result(self, side, meal, language, preference, has_image, second_look, mode):
        assert meal["meal"] == "lunch"
        assert meal["language"] == language
        if not second_look or "focus" in meal:
            assert meal["focus"] == "custom"
        if not second_look or "private_preference" in meal:
            assert meal["private_preference"] == preference
        description = meal.get("description", "")
        assert description in {"Fixture rice and greens", "Fixture rice and tofu", "", "Fixture text only"}
        if mode == "second-look-unknown-hold":
            assert side == "reader" and has_image and not second_look
        else:
            assert has_image == (side == "owner" and description != "Fixture text only")
        expected_kcal = 540 if description == "Fixture rice and greens" else None
        if not second_look or "user_estimated_kcal" in meal:
            assert meal["user_estimated_kcal"] == expected_kcal
        if second_look:
            assert has_image
        deadline = time.monotonic() + 8
        mode_file = Path("mode")
        while (mode := mode_file.read_text()) in {"", "hold", "second-look-unknown-hold"} and time.monotonic() < deadline:
            time.sleep(0.03)
        result = {
            "calorie_range": {"low": 410, "high": 560},
            "analysis": "Synthetic " + side + " analysis",
            "suggestion": "Synthetic " + side + " suggestion",
        }
        if mode == "invalid":
            result["calorie_range"] = {"low": 560, "high": 410}
        elif mode == "echo":
            result["suggestion"] = preference
        elif mode == "alternate":
            result["calorie_range"] = {"low": 390, "high": 550}
        elif mode == "second-look-unknown" or (mode == "second-look-estimate" and not second_look):
            result["calorie_range"] = None
        return result

    def grouped_result(self, key, meal, pictures, photo_batch, synthesis, mode, expected_pictures):
        if mode == "batch-album":
            # The first merge exceeds this synthetic model's context. It can
            # only accept two observations at a time, never original images.
            if synthesis:
                assert not pictures and not photo_batch
                indices = [batch["analysis"] for batch in meal["batches"]]
                print("merge " + " ".join(indices))
                if len(indices) > 2:
                    body = b'{"error":{"code":"context_length_exceeded"}}'
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return None
                result = ",".join(indices)
            else:
                assert photo_batch
                indices = [expected_pictures.index(sha256(pic).hexdigest()) for pic in pictures]
                result = ",".join(map(str, indices))
                print("photos " + result)
            return {"analysis": result, "suggestion": "Synthetic", "calorie_range": {"low": 220, "high": 390}}
        if synthesis:
            print("meal synthesis")
            assert not pictures and not photo_batch and self.server.grouped_key == key
            assert [batch["analysis"] for batch in meal["batches"]] == ["Synthetic batch 3", "Synthetic batch 2"]
            assert [batch["suggestion"] for batch in meal["batches"]] == ["Synthetic note 3", "Synthetic note 2"]
            assert [batch["calorie_range"] for batch in meal["batches"]] == [
                {"low": 330, "high": 480}, {"low": 220, "high": 320},
            ]
            return {
                "calorie_range": {"low": 460, "high": 700},
                "analysis": "Synthetic combined analysis", "suggestion": "Synthetic combined suggestion",
            }
        count = len(pictures)
        if not photo_batch:
            print(f"analysis owner {count} photos")
            assert count == len(set(pictures)) == 5
            assert [sha256(picture).hexdigest() for picture in pictures] == expected_pictures
            assert meal["user_estimated_kcal"] is None and not meal["description"]
            self.server.grouped_key = key
            self.server.grouped_pictures = pictures
            self.send_error(413)
            return None
        print(f"photo batch {count}")
        assert count in (2, 3) and self.server.grouped_key == key
        originals = self.server.grouped_pictures
        assert pictures == (originals[:3] if count == 3 else originals[3:])
        if mode == "batch-failure" and count == 2:
            self.send_error(503)
            return None
        return {
            "calorie_range": {"low": 110 * count, "high": 160 * count},
            "analysis": f"Synthetic batch {count}", "suggestion": f"Synthetic note {count}",
        }


tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("server.crt", "server.key")
tls.sni_callback = common["check_sni"]
server = HTTPServer(("0.0.0.0", 8443), WellnessPeer)
server.socket = tls.wrap_socket(server.socket, server_side=True)
print("ready")
server.serve_forever()
"""


def client_id():
    return str(uuid4())


def entry(kind, day, minute, **fields):
    return dict(
        client_id=client_id(),
        kind=kind,
        description="",
        water_ml=0,
        local_time=f"{day}T{minute}",
    ) | fields


class Journal:
    def __init__(self, base, who, nonpublic):
        self.base = base + "/api/v2"
        self.who = who
        self.nonpublic = nonpublic

    def request(self, path, body=None, *, status=200, method=None, params=None, headers=None, files=None):
        verb = method or ("GET" if body is None and files is None else "POST")
        response = self.who.request(
            verb,
            self.base + path,
            json=body,
            params=params,
            headers=headers,
            files=files,
            timeout=14,
            allow_redirects=False,
        )
        expected = status if isinstance(status, tuple) else (status,)
        assert response.status_code in expected, (verb, path, expected, response.status_code)
        assert all(secret not in response.content for secret in self.nonpublic), (verb, path)
        if path.startswith(ROOT + "/"):
            assert BASE.encode() not in response.content, (verb, path)
            if not path.endswith("/photo"):
                assert "no-store" in response.headers.get("Cache-Control", ""), (verb, path)
        return response

    def json(self, path, body=None, **options):
        response = self.request(path, body, **options)
        return response.json() if response.content else None

    def listed(self, scope, day=None, owner_id=None, *, status=200, category=None):
        result = self.json(
            ENTRIES,
            params={"scope": scope, "day": day, "owner_id": owner_id, "category": category},
            status=status,
        )
        return result["items"] if status == 200 else result

    def summary(self, start, end, *, status=200):
        result = self.json(ROOT + "/summary", params={"start": start, "end": end}, status=status)
        return result["days"] if status == 200 else result


def pins(work, host, user_ids):
    ca = (work / "ca.crt").read_text()
    return [
        dict(
            user_id=user_ids[username],
            connection_id=CONNECTION,
            protocol="openai-chat",
            base_url=BASE,
            address=host,
            ca_pem=ca,
        )
        for username in MODELS
    ]


def configure(journal, username, key, supports_image, *, assistant=True):
    connection = dict(
        id=CONNECTION,
        kind="chat",
        name="Synthetic wellness model",
        protocol="openai-chat",
        base_url=BASE,
        model=MODELS[username],
        api_key=key,
        input_types=["text", "image"] if supports_image else ["text"],
    )
    journal.json(
        "/ai/settings",
        {"connections": [connection], "assistant": CONNECTION if assistant else "", "cleanup": CONNECTION},
    )
    result = journal.json(SETTINGS)
    expected = {"model": MODELS[username], "supports_image": supports_image} if assistant else None
    metadata = result["model"]
    if assistant:
        binding = metadata.pop("binding")
        assert len(binding) == 64 and len(bytes.fromhex(binding)) == 32
    assert metadata == expected


def grant(journal, user, username, permit_analysis, *, previous=None, status=204):
    journal.request(
        f"{ROOT}/shares/{user}",
        {"username": username, "allow_analysis": permit_analysis, "previous": previous},
        method="PUT",
        status=status,
    )


def row_ids(rows):
    return {row["id"] for row in rows}


def analyze(journal, meal, command, status=201):
    return journal.json(f"{ENTRIES}/{meal['id']}/analyze", command, status=status)


def command(meal, language):
    return {"client_id": client_id(), "revision": meal["revision"], "language": language}


def comment(journal, meal, text, *, status=201):
    return journal.json(
        f"{ENTRIES}/{meal['id']}/comments",
        {"client_id": client_id(), "revision": meal["revision"], "body": text},
        status=status,
    )


def edit_body(original, revision, **changes):
    return {key: value for key, value in original.items() if key != "client_id"} | {
        "revision": revision,
        **changes,
    }


def setup(owner, peer, admin, user_ids, keys, events):
    preferences = {"water_goal": 0, "preset": "balanced", "preference": "", "revision": 0}
    default = owner.json(SETTINGS)
    for journal in (owner, peer, admin):
        settings = journal.json(SETTINGS)
        assert settings["preferences"] == preferences and settings["people"] == [] and settings["model"] is None
    for changes in ({"water_goal": 99}, {"water_goal": 10001}, {"preset": "custom"}, {"revision": -1}):
        owner.json(SETTINGS, preferences | changes, method="PUT", status=422)
    for journal, marker in ((owner, OWNER_PREFERENCE), (peer, READER_PREFERENCE)):
        saved = preferences | {"water_goal": 1800, "preset": "custom", "preference": marker}
        assert journal.json(SETTINGS, saved, method="PUT")["revision"] == 1
        assert journal.json(SETTINGS)["preferences"] == saved | {"revision": 1}
        journal.json(SETTINGS, saved, method="PUT", status=409)
    configure(owner, "mapper", keys["mapper"], supports_image=True)
    configure(peer, "reader", keys["reader"], supports_image=False, assistant=False)
    assert not admin.json(SETTINGS)["model"] and events() == ["ready"]

    reader = owner.json(ROOT + "/people", {"username": "reader"})
    assert reader["id"] == user_ids["reader"] and reader["username"] == "reader" and "email" not in reader
    owner.json(ROOT + "/people", {"username": "read"}, status=404)
    owner.json(ROOT + "/people", {"username": "mapper"}, status=404)
    grant(owner, user_ids["reader"], "visitor", False, status=404)
    print("PASS private defaults, revision guarding, exact account lookup and local model selection")
    return (date.fromisoformat(default["today"]) - timedelta(days=2)).isoformat()


def visibility(owner, peer, admin, user_ids, when, owner_items, peer_item, manual):
    reader, mapper = user_ids["reader"], user_ids["mapper"]
    assert row_ids(owner.listed("mine", when)) == owner_items
    assert row_ids(owner.listed("circle", when)) == owner_items
    assert row_ids(peer.listed("circle", when)) == {peer_item}
    assert admin.listed("circle", when) == [] and not admin.summary(when, when)
    owner.listed("mine", status=422)
    owner.listed("shared", when, status=422)
    owner.listed("unknown", when, status=422)
    peer.listed("shared", when, mapper, status=404)
    admin.listed("shared", when, mapper, status=404)
    meal = f"{ENTRIES}/{manual['id']}"
    for who in (peer, admin):
        who.request(meal + "/photo", status=404)
        who.request(meal + "/comments", status=404)
        analyze(who, manual, command(manual, "en"), status=404)
    admin.request(meal, params={"revision": manual["revision"]}, method="DELETE", status=404)

    grant(owner, reader, "reader", False)
    assert row_ids(peer.listed("shared", when, mapper)) == owner_items
    assert row_ids(peer.listed("circle", when)) == {peer_item}
    assert row_ids(owner.listed("circle", when)) == owner_items
    incoming = next(row for row in peer.json(SETTINGS)["people"] if row["id"] == mapper)
    assert incoming["incoming"] is False and incoming["outgoing"] is None
    analyze(peer, manual, command(manual, "en"), status=403)
    grant(peer, mapper, "mapper", False)
    assert row_ids(peer.listed("circle", when)) == owner_items | {peer_item}
    assert row_ids(owner.listed("circle", when)) == owner_items | {peer_item}
    assert admin.listed("circle", when) == []
    admin.listed("shared", when, mapper, status=404)

    accepted = peer.request(meal + "/photo")
    assert accepted.headers["Content-Type"] == "image/jpeg" and accepted.content.startswith(b"\xff\xd8")
    assert accepted.headers.get("ETag") and "private" in accepted.headers["Cache-Control"]
    assert "no-cache" in accepted.headers["Cache-Control"]
    conditional = {"If-None-Match": accepted.headers["ETag"]}
    peer.request(meal + "/photo", headers=conditional, status=304)
    admin.request(meal + "/photo", headers=conditional, status=404)
    print("PASS one-way access, mutual feed, administrator isolation and conditional photo authorization")
    return conditional


def comments(owner, peer, admin, user_ids, keys, when, manual, estimated, events, mode):
    reader = user_ids["reader"]
    path = f"{ENTRIES}/{manual['id']}/comments"
    text = {"client_id": client_id(), "revision": manual["revision"], "body": "Synthetic reader comment"}
    written = peer.json(path, text, status=201)
    assert peer.json(path, text, status=201) == written
    peer.json(path, text | {"body": "Changed retry"}, status=409)
    peer.json(path, text | {"client_id": client_id(), "revision": manual["revision"] + 1}, status=409)
    admin.json(path, text, status=404)
    owner.request(f"{COMMENTS}/{written['id']}", method="DELETE", status=404)
    admin.request(f"{COMMENTS}/{written['id']}", method="DELETE", status=404)

    grant(owner, reader, "reader", True, previous=False)
    old_binding = owner.json(SETTINGS)["model"]["binding"]
    configure(owner, "mapper", keys["mapper"], supports_image=False)
    analyze(owner, manual, command(manual,"zh") | {"model_binding": old_binding}, status=409)
    configure(owner, "mapper", keys["mapper"], supports_image=True)
    analyze(peer, estimated, command(estimated, "en"), status=422)
    assert events() == ["ready"]
    configure(peer, "reader", keys["reader"], supports_image=False)
    owner_job = command(manual, "zh") | {"model_binding": owner.json(SETTINGS)["model"]["binding"]}
    owner_answer = analyze(owner, manual, owner_job)
    assert analyze(owner, manual, owner_job) == owner_answer
    peer_job = command(estimated, "en")
    peer_answer = analyze(peer, estimated, peer_job)
    assert analyze(peer, estimated, peer_job) == peer_answer
    assert events() == ["ready", "analysis owner", "analysis reader"]
    assert owner.summary(when, when)[0]["kcal_low"] == 540
    assert owner.summary(when, when)[0]["kcal_count"] == 1
    before = events()
    for failure in ("invalid", "echo"):
        mode.write_text(failure)
        analyze(owner, estimated, command(estimated, "zh"), status=502)
    assert events() == before + ["analysis owner"] * 2
    assert owner.summary(when, when)[0]["kcal_count"] == 1
    assert row_ids(owner.json(f"{ENTRIES}/{estimated['id']}/comments")["items"]) == {peer_answer["id"]}

    mode.write_text("alternate")
    old_estimate = analyze(owner, estimated, command(estimated, "zh"))
    assert owner.summary(when, when)[0]["kcal_low"] == 930
    mode.write_text("normal")
    owner_estimate = analyze(owner, estimated, command(estimated, "zh"))

    visible = {row["id"]: row for row in owner.listed("mine", when)}
    manual_comments = {row["id"]: row for row in visible[manual["id"]]["comments"]}
    estimated_comments = {row["id"]: row for row in visible[estimated["id"]]["comments"]}
    assert written["id"] in manual_comments
    for answer, rows, identity in (
        (owner_answer, manual_comments, "owner"),
        (peer_answer, estimated_comments, "reader"),
    ):
        result = rows[answer["id"]]
        assert result["body"] == f"Synthetic {identity} analysis"
        assert result["suggestion"] == f"Synthetic {identity} suggestion"
        assert result["used_image"] is (identity == "owner")
        assert result["model"] == MODELS["mapper" if identity == "owner" else "reader"]
    assert written["id"] not in estimated_comments
    assert row_ids(peer.json(COMMENTS)["items"]) == {written["id"], peer_answer["id"]}
    assert row_ids(owner.json(COMMENTS)["items"]) == {owner_answer["id"], owner_estimate["id"], old_estimate["id"]}
    assert not admin.json(COMMENTS)["items"]
    visitor = user_ids["visitor"]
    grant(owner, visitor, "visitor", False)
    admin_view = next(row for row in admin.listed("shared", when, user_ids["mapper"]) if row["id"] == manual["id"])
    assert row_ids(admin_view["comments"]) == {owner_answer["id"]}
    assert row_ids(admin.json(path)["items"]) == {owner_answer["id"]}
    owner.request(f"{ROOT}/shares/{visitor}", method="DELETE", status=204)
    peer.request(f"{COMMENTS}/{written['id']}", method="DELETE", status=204)
    peer.json(path, text, status=409)
    assert written["id"] not in row_ids(peer.json(COMMENTS)["items"])
    assert written["id"] not in row_ids(
        next(row for row in owner.listed("mine", when) if row["id"] == manual["id"])["comments"]
    )
    print("PASS comment ownership, model binding, photo consent and request replay")
    return {owner_estimate["id"], old_estimate["id"]}, peer_answer


def revoked(owner, peer, user_ids, when, manual, estimated, owner_answers, peer_answer, conditional, events, mode):
    path = f"{ENTRIES}/{manual['id']}"
    reader, mapper = user_ids["reader"], user_ids["mapper"]
    before = events()
    mode.write_text("hold")
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(analyze, peer, estimated, command(estimated, "en"), 404)
        try:
            deadline = monotonic() + 5
            while events() != before + ["analysis reader"]:
                if monotonic() >= deadline or future.done():
                    raise AssertionError("The synthetic analysis did not reach the held provider")
                sleep(0.04)
            owner.request(f"{ROOT}/shares/{reader}", method="DELETE", status=204)
        finally:
            mode.write_text("normal")
        future.result(timeout=10)

    peer.listed("shared", when, mapper, status=404)
    assert mapper not in {row["owner_id"] for row in peer.listed("circle", when)}
    assert reader not in {row["owner_id"] for row in owner.listed("circle", when)}
    denied = peer.request(path + "/photo", headers=conditional, status=404)
    assert "ETag" not in denied.headers
    peer.request(path + "/comments", status=404)
    comment(peer, manual, "Revoked comment", status=404)
    analyze(peer, manual, command(manual, "en"), status=404)
    assert events() == before + ["analysis reader"]
    grant(owner, reader, "reader", False, previous=True, status=409)
    after = next(row for row in owner.listed("mine", when) if row["id"] == estimated["id"])
    assert row_ids(after["comments"]) == owner_answers | {peer_answer["id"]}
    own, = peer.json(COMMENTS)["items"]
    assert own["id"] == peer_answer["id"] and own["body"] is None and "entry_id" not in own
    peer.request(f"{COMMENTS}/{peer_answer['id']}", method="DELETE", status=204)
    assert peer.json(COMMENTS)["items"] == []
    assert row_ids(owner.json(f"{ENTRIES}/{estimated['id']}/comments")["items"]) == owner_answers
    print("PASS revoke during analysis, stale share edits and revoked photo/comment visibility")


def second_look(owner, peer, admin, user_ids, keys, day, events, mode):
    image = b64encode(PNG).decode()
    visible, unclear, manual, text = [
        owner.json(ENTRIES, payload, status=201)
        for payload in (
            entry("lunch", day, "11:10", photo=image),
            entry("lunch", day, "11:30", photo=image),
            entry("lunch", day, "12:04", photo=image, description="Fixture rice and greens", kcal=540),
            entry("lunch", day, "12:35", description="Fixture text only"),
        )
    ]
    binding = owner.json(SETTINGS)["model"]["binding"]
    for meal, scenario, expected, calls in (
        (visible, "second-look-estimate", (410, 560), ["analysis owner", "second look owner"]),
        (unclear, "second-look-unknown", (None, None), ["analysis owner", "second look owner"]),
        (manual, "second-look-estimate", (410, 560), ["analysis owner", "second look owner"]),
        (text, "second-look-unknown", (None, None), ["analysis owner"]),
    ):
        before = events()
        mode.write_text(scenario)
        request = command(meal, "zh") | {"model_binding": binding}
        answer = analyze(owner, meal, request)
        assert analyze(owner, meal, request) == answer
        assert events() == before + calls
        (saved,) = owner.json(f"{ENTRIES}/{meal['id']}/comments")["items"]
        assert saved["id"] == answer["id"] and saved["kind"] == "arona"
        assert saved["used_image"] is (meal is not text) and saved["model"] == MODELS["mapper"]
        assert (saved["kcal_low"], saved["kcal_high"]) == expected

    rows = {row["id"]: row for row in owner.listed("mine", day)}
    assert (rows[manual["id"]]["kcal_low"], rows[manual["id"]]["kcal_high"]) == (540, 540)
    (legacy_photo,) = rows[visible["id"]]["photo_ids"]
    legacy_path = f"{ENTRIES}/{visible['id']}/photo"
    assert owner.request(legacy_path).content == owner.request(
        legacy_path, params={"photo_id": legacy_photo},
    ).content
    (summary,) = owner.summary(day, day)
    assert (summary["kcal_low"], summary["kcal_high"], summary["kcal_count"]) == (950, 1100, 2)

    before = events()
    analyze(admin, visible, command(visible, "en"), status=404)
    assert events() == before
    reader = user_ids["reader"]
    grant(owner, reader, "reader", True)
    configure(peer, "reader", keys["reader"], supports_image=True)
    previous = owner.json(f"{ENTRIES}/{unclear['id']}/comments")["items"]
    mode.write_text("second-look-unknown-hold")
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(analyze, peer, unclear, command(unclear, "en"), 404)
        try:
            deadline = monotonic() + 5
            while events() != before + ["analysis reader"]:
                if monotonic() >= deadline or future.done():
                    raise AssertionError("The first photo analysis did not reach the held provider")
                sleep(0.04)
            owner.request(f"{ROOT}/shares/{reader}", method="DELETE", status=204)
        finally:
            mode.write_text("second-look-estimate")
        future.result(timeout=10)
    assert events() == before + ["analysis reader"]
    assert owner.json(f"{ENTRIES}/{unclear['id']}/comments")["items"] == previous
    print("PASS photo second look, single saved comment, replay, unknown and manual values, and revocation")


def distinct_photo(index):
    def chunk(tag, data):
        return pack("!I", len(data)) + tag + data + pack("!I", crc32(tag + data))

    width = 8 + index
    pixels = (b"\0" + bytes((index * 30 % 256, 50, 180)) * width) * 8
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", pack("!IIBBBBB", width, 8, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", compress(pixels))
        + chunk(b"IEND", b"")
    )


def upload_photo(journal, index):
    result = journal.json(
        PHOTO_UPLOADS, files={"file": (f"meal-{index}.png", distinct_photo(index), "image/png")}, status=201,
    )
    assert str(UUID(result["id"])) == result["id"]
    return result["id"]


def multiple_photos(owner, peer, admin, user_ids, day, events, mode):
    originals = [upload_photo(owner, index) for index in range(5)]
    extra = upload_photo(owner, 5)
    foreign = upload_photo(peer, 6)
    discarded = upload_photo(owner, 7)
    peer.request(f"{PHOTO_UPLOADS}/{discarded}", method="DELETE", status=404)
    owner.request(f"{PHOTO_UPLOADS}/{discarded}", method="DELETE", status=204)
    before_rows = row_ids(owner.listed("mine", day))
    payload = entry("lunch", day, "14:36", photo_ids=originals)
    for rejected in ([extra, foreign], [extra, discarded]):
        error = owner.json(ENTRIES, payload | {"photo_ids": rejected}, status=404)
        assert error["detail"] == "wellness_photo_unavailable"
    owner.json(ENTRIES, payload | {"photo_ids": [extra, extra]}, status=422)
    assert row_ids(owner.listed("mine", day)) == before_rows

    saved = owner.json(ENTRIES, payload, status=201)
    assert owner.json(ENTRIES, payload, status=201) == saved
    owner.request(f"{PHOTO_UPLOADS}/{originals[0]}", method="DELETE", status=404)
    path = f"{ENTRIES}/{saved['id']}"
    photo_path = path + "/photo"

    def readback():
        return next(row for row in owner.listed("mine", day) if row["id"] == saved["id"])

    assert readback()["photo_ids"] == originals
    bytes_by_id = {
        photo_id: owner.request(photo_path, params={"photo_id": photo_id}).content for photo_id in originals
    }
    assert len(set(bytes_by_id.values())) == 5
    assert owner.request(photo_path).content == bytes_by_id[originals[0]]
    for journal in (peer, admin):
        journal.request(photo_path, params={"photo_id": originals[1]}, status=404)

    error = owner.json(
        path, edit_body(payload, saved["revision"], description="Rejected draft", photo_ids=[extra, foreign]),
        method="PUT", status=404,
    )
    assert error["detail"] == "wellness_photo_unavailable"
    unchanged = readback()
    assert unchanged["revision"] == saved["revision"]
    assert unchanged["description"] == "" and unchanged["photo_ids"] == originals

    removed = originals[3]
    ordered = [originals[4], originals[2], extra, originals[0], originals[1]]
    edited = owner.json(path, edit_body(payload, saved["revision"], photo_ids=ordered), method="PUT")
    owner.request(photo_path, params={"photo_id": removed}, status=404)
    assert owner.request(photo_path).content == bytes_by_id[ordered[0]]
    assert readback()["photo_ids"] == ordered
    without_photos = {key: value for key, value in payload.items() if key != "photo_ids"}
    edited = owner.json(path, edit_body(without_photos, edited["revision"]), method="PUT")
    assert readback()["photo_ids"] == ordered
    current = edited | {"id": saved["id"]}
    reader = user_ids["reader"]
    grant(owner, reader, "reader", False)
    assert peer.request(photo_path, params={"photo_id": ordered[1]}).content == bytes_by_id[ordered[1]]
    before = events()
    analyze(peer, current, command(current, "en"), status=403)
    assert events() == before
    owner.request(f"{ROOT}/shares/{reader}", method="DELETE", status=204)
    peer.request(photo_path, params={"photo_id": ordered[1]}, status=404)

    expected_bytes = [owner.request(photo_path, params={"photo_id": photo_id}).content for photo_id in ordered]
    digests = " ".join(sha256(data).hexdigest() for data in expected_bytes)
    batch_calls = ["analysis owner 5 photos", "photo batch 3", "photo batch 2"]
    binding = owner.json(SETTINGS)["model"]["binding"]
    before = events()
    mode.write_text("batch-failure " + digests)
    analyze(owner, current, command(current, "zh") | {"model_binding": binding}, status=502)
    assert events() == before + batch_calls
    assert owner.json(path + "/comments")["items"] == []
    assert readback()["kcal_low"] is None

    before = events()
    mode.write_text("batch-estimate " + digests)
    request = command(current, "zh") | {"model_binding": binding}
    answer = analyze(owner, current, request)
    assert analyze(owner, current, request) == answer
    assert events() == before + [*batch_calls, "meal synthesis"]
    (combined,) = owner.json(path + "/comments")["items"]
    assert combined["id"] == answer["id"] and combined["body"] == "Synthetic combined analysis"
    assert combined["used_image"] and combined["model"] == MODELS["mapper"]
    assert (combined["kcal_low"], combined["kcal_high"]) == (460, 700)
    mode.write_text("normal")

    owner.json(path, edit_body(payload, edited["revision"], photo_ids=[]), method="PUT", status=422)
    assert readback()["photo_ids"] == ordered
    owner.json(path, edit_body(payload, edited["revision"], photo_ids=[], description="Photos removed"), method="PUT")
    assert readback()["photo_ids"] == []
    owner.request(photo_path, status=404)
    owner.request(photo_path, params={"photo_id": ordered[1]}, status=404)
    print("PASS atomic meal photo updates, ordering, private access, 5-to-3-and-2 synthesis, and batch failure")


def large_album(owner, day, events, mode):
    photos = [upload_photo(owner, index) for index in range(17)]
    saved = owner.json(ENTRIES, entry("dinner", day, "18:36", photo_ids=photos), status=201)
    path = f"{ENTRIES}/{saved['id']}"
    hashes = [sha256(owner.request(path + "/photo", params={"photo_id": p}).content).hexdigest()
              for p in photos]
    assert len(set(hashes)) == 17
    request = command(saved, "en") | {"model_binding": owner.json(SETTINGS)["model"]["binding"], "follow": True}
    before = events()
    mode.write_text("batch-album " + " ".join(hashes))
    answer = analyze(owner, saved, request)
    assert analyze(owner, saved, request) == answer
    (combined,) = owner.json(path + "/comments")["items"]
    assert combined["id"] == answer["id"] and combined["body"] == ",".join(map(str, range(17)))
    owner.request(f"{COMMENTS}/{answer['id']}", method="DELETE", status=204)
    analyze(owner, saved, request, status=409)
    assert not owner.json(path + "/comments")["items"]
    a, b, c = "0,1,2,3,4,5", "6,7,8,9,10,11", "12,13,14,15,16"
    assert events() == before + [
        f"photos {a}", f"photos {b}", f"photos {c}", f"merge {a} {b} {c}", f"merge {a} {b}", f"merge {a},{b} {c}",
    ]
    mode.write_text("normal")
    print("PASS 17 ordered photos in 6/6/5 batches, nested merge on context rejection, durable replay and deletion")


def exercise(base, user_ids, keys, events, mode):
    _, *sessions = clients(base + "/api", ("mapper", "reader", "visitor"))
    synthetic_secrets = [key.encode() for key in keys.values()]
    with ExitStack() as stack:
        anonymous = stack.enter_context(requests.Session())
        anonymous.trust_env = False
        owner, peer, admin = [
            Journal(base, stack.enter_context(session), list(synthetic_secrets))
            for session in sessions
        ]
        owner.nonpublic.append(READER_PREFERENCE.encode())
        peer.nonpublic.append(OWNER_PREFERENCE.encode())
        admin.nonpublic.extend([OWNER_PREFERENCE.encode(), READER_PREFERENCE.encode()])
        assert admin.json("/user").get("is_admin")
        assert admin.json("/admin/overview")["users"] >= 3
        Journal(base, anonymous, []).request(SETTINGS, status=401)
        when = setup(owner, peer, admin, user_ids, keys, events)
        planned = entry("lunch", when, "12:04", description="Fixture rice and greens", kcal=540,
                        photo=b64encode(PNG).decode())
        exact = entry("lunch", when, "13:25", description="Fixture rice and tofu", photo=b64encode(PNG).decode())
        water = entry("water", when, "09:13", water_ml=375)
        unknown = entry("snack", when, "17:14", description="Fixture fruit")
        for invalid in (
            planned | {"client_id": "not-a-uuid"},
            entry("water", when, "09:13", water_ml=5001),
            entry("water", when, "09:13", water_ml=0),
            entry("water", when, "09:13", water_ml=750, kcal=10),
            entry("lunch", when, "12:34", description="Photo", photo="broken base64"),
            entry("lunch", when, "12:34", description="Invalid calories", kcal=100000),
            entry("snack", when, "25:04", description="Invalid civil time"),
        ):
            owner.json(ENTRIES, invalid, status=422)
        peer_item = peer.json(ENTRIES, entry("water", when, "08:40", water_ml=200), status=201)
        manual, estimated, hydration, snack = [
            owner.json(ENTRIES, payload, status=201) for payload in (planned, exact, water, unknown)
        ]
        assert owner.json(ENTRIES, water, status=201) == hydration
        assert owner.json(ENTRIES, planned, status=201) == manual
        owner.json(ENTRIES, water | {"water_ml": 400}, status=409)
        analyze(owner, hydration, command(hydration, "zh"), status=422)
        admin.request(ENTRIES, water | {"owner_id": user_ids["mapper"]}, status=422)
        owner_items = {manual["id"], estimated["id"], hydration["id"], snack["id"]}
        assert row_ids(owner.listed("mine", when, category="food")) == owner_items - {hydration["id"]}
        assert row_ids(owner.listed("mine", when, category="water")) == {hydration["id"]}
        conditional = visibility(owner, peer, admin, user_ids, when, owner_items, peer_item["id"], manual)
        meal_path = f"{ENTRIES}/{manual['id']}"
        admin.json(meal_path, edit_body(planned, manual["revision"]), method="PUT", status=404)
        peer.json(meal_path, edit_body(planned, manual["revision"]), method="PUT", status=404)

        owner_answers, peer_answer = comments(
            owner, peer, admin, user_ids, keys, when, manual, estimated, events, mode,
        )
        summary = owner.summary(when, when)
        assert summary == [dict(
            day=when, water_ml=375, water_count=1, meal_count=3, breakfast=0, lunch=2, dinner=0, snack=1,
            kcal_low=950, kcal_high=1100, kcal_count=2,
        )], summary
        tomorrow = (date.fromisoformat(when) + timedelta(days=1)).isoformat()
        assert owner.summary(tomorrow, tomorrow) == []
        assert peer.summary(when, when)[0]["water_ml"] == 200
        assert peer.summary(when, when)[0]["kcal_low"] is None
        assert peer.summary(when, when)[0]["kcal_high"] is None
        owner.summary(tomorrow, when, status=422)
        print("PASS civil date ranges, missing estimates and deduplicated meal/water accounting")

        revoked(owner, peer, user_ids, when, manual, estimated, owner_answers, peer_answer, conditional, events, mode)
        # Text edits advance the entry revision, but do not replace the image.
        original = owner.request(meal_path + "/photo")
        photo_tag = {"If-None-Match": original.headers["ETag"]}
        edit = edit_body(planned, manual["revision"], description="Updated description")
        del edit["photo"]
        updated = owner.json(meal_path, edit, method="PUT")
        assert updated["revision"] > manual["revision"]
        owner.request(meal_path + "/photo", headers=photo_tag, status=304)
        peer.request(meal_path + "/photo", headers=photo_tag, status=404)
        print("PASS unchanged photo after a text edit and fresh authorization before 304")
        water_path = f"{ENTRIES}/{hydration['id']}"
        changed = edit_body(water, hydration["revision"], water_ml=480, local_time=f"{tomorrow}T10:15")
        revised = owner.json(water_path, changed, method="PUT")
        assert revised["revision"] == hydration["revision"] + 1
        owner.json(water_path, changed, method="PUT", status=409)
        owner.request(water_path, method="DELETE", params={"revision": hydration["revision"]}, status=409)
        assert owner.summary(when, when)[0]["water_count"] == 0
        assert owner.summary(tomorrow, tomorrow)[0]["water_ml"] == 480
        owner.request(water_path, method="DELETE", params={"revision": revised["revision"]}, status=204)
        owner.json(ENTRIES, water, status=409)
        assert owner.summary(tomorrow, tomorrow) == []
        print("PASS revision-guarded edits, calendar-day moves and deletion")
        second_look(owner, peer, admin, user_ids, keys, tomorrow, events, mode)
        multiple_photos(owner, peer, admin, user_ids, tomorrow, events, mode)
        large_album(owner, tomorrow, events, mode)


def main(exercise=exercise):
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        snapshot = root / "reference"
        restore(db, snapshot, dump("reference", snapshot))
        cli(db, root, "migrate", "up")
        ids = {
            username: int(sql(db, "SELECT id FROM users WHERE username='" + username + "'"))
            for username in ("mapper", "reader", "visitor")
        }
        assert len(set(ids.values())) == 3 and min(ids.values()) > 0
        cli(db, root, "user", "set-admin", "visitor", "--admin")
        keys = {username: "lab-wellness-" + token_hex(24) for username in MODELS}
        credentials = {
            keys["mapper"]: ["owner", MODELS["mapper"], OWNER_PREFERENCE, "zh-Hans"],
            keys["reader"]: ["reader", MODELS["reader"], READER_PREFERENCE, "en"],
        }
        documents = dict(keys=json.dumps(credentials).encode(), common=MOCK.read_bytes(), token=b"unused")
        with private_peer(root, DOMAIN, PEER, documents) as (host, events, mode):
            files = root / "files"
            files.mkdir()
            with candidate(
                db,
                files,
                SUPERADMIN_IDS=str(ids["visitor"]),
                MODEL_PRIVATE_UPSTREAMS=json.dumps(pins(root, host, ids)),
            ) as base:
                exercise(base, ids, keys, events, mode)


if __name__ == "__main__":
    main()
