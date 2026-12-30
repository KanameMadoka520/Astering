"""Exercise the wellness journal with real HTTP, PostgreSQL and an internal model peer.

Run with an existing synthetic lab and a freshly built candidate:
tools/rewrite/lab run python3 -Bu tools/rewrite/wellness_http.py
"""

from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import date, timedelta
import json
import os
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from uuid import uuid4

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
CONNECTION = "journal"
MODELS = {"mapper": "lab-wellness-owner", "reader": "lab-wellness-reader"}
OWNER_PREFERENCE = "Synthetic owner preference marker"
READER_PREFERENCE = "Synthetic reader preference marker"
PNG = drive["png"]()

PEER = r"""
from http.server import HTTPServer
from pathlib import Path
from base64 import b64decode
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
        assert "calorie_range" in system["content"]
        content = user["content"]
        has_image = isinstance(content, list)
        if has_image:
            assert side == "owner"
            text, image = content
            assert text["type"] == "text" and image["type"] == "image_url"
            header, data = image["image_url"]["url"].split(",", 1)
            assert header == "data:image/jpeg;base64"
            decoded = b64decode(data, validate=True)
            assert decoded.startswith(bytes.fromhex("ffd8ff")) and decoded.endswith(bytes.fromhex("ffd9"))
            content = text["text"]
        meal = json.loads(content)
        assert meal["meal"] == "lunch"
        assert meal["language"] == language
        assert meal["focus"] == "custom"
        assert meal["private_preference"] == preference
        assert meal["description"] in {"Fixture rice and greens", "Fixture rice and tofu"}
        assert has_image == (side == "owner")
        if meal["description"] == "Fixture rice and greens":
            assert meal["user_estimated_kcal"] == 540
        else:
            assert meal["user_estimated_kcal"] is None
        print("analysis " + side)
        deadline = time.monotonic() + 8
        while Path("mode").read_text() == "hold" and time.monotonic() < deadline:
            time.sleep(0.03)
        mode = Path("mode").read_text()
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
        output = json.dumps(result)
        message = {"role": "assistant", "content": output}
        if request.get("stream"):
            self.respond([
                {"model": model, "choices": [{"index": 0, "delta": message}]},
                {"model": model, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
            ], True)
        else:
            self.respond({"model": model, "choices": [{"message": message, "finish_reason": "stop"}]})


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

    def request(self, path, body=None, *, status=200, method=None, params=None, headers=None):
        verb = method or ("GET" if body is None else "POST")
        response = self.who.request(
            verb,
            self.base + path,
            json=body,
            params=params,
            headers=headers,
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
