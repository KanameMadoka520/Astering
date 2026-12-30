"""Exercise saved wellness reviews with the real HTTP API and a private model peer.

Run with the synthetic lab and a freshly built candidate:
tools/rewrite/lab run python3 -Bu tools/rewrite/wellness_review_http.py
"""

from base64 import b64encode
from contextlib import ExitStack
from datetime import date, timedelta
import json
import os
from pathlib import Path
import re
from secrets import token_hex
from tempfile import TemporaryDirectory

REVIEWS = "/wellness/reviews"
SLEEP = "/wellness/sleep"
START = date(2025, 2, 10)
END = START + timedelta(days=3)
MEAL = {"mapper": "Rice with tofu fixture meal", "reader": "Pasta fixture meal"}
PREFERENCE = {"mapper": "Owner fixture meal preference", "reader": "Reader fixture meal preference"}
FOCUS = {"mapper": "Owner fixture review focus", "reader": "Reader fixture review focus"}
SLEEP_NOTE = {"mapper": "Private owner sleep note", "reader": "Private reader sleep note"}
COMMENT = "Reader fixture comment on shared lunch"
GOAL = {"mapper": 1800, "reader": 2400}
REPORT = {
    "mapper": {
        "summary": "这段时间只有部分日期有打卡。",
        "meals": "有一餐记录了热量。",
        "hydration": "有记录的饮水量较少。",
        "sleep": "有一晚记录了睡眠。",
        "outlook": "继续用已有记录观察一段时间。",
        "actions": ["有空时补记饮水。", "试着记录餐食搭配。"],
    },
    "reader": {
        "summary": "Some days have journal entries.",
        "meals": "One dinner was recorded.",
        "hydration": "Hydration reflects the recorded amount.",
        "sleep": "One nap was recorded.",
        "outlook": "Track another week before comparing changes.",
        "actions": ["Log a glass of water when you drink it."],
    },
}


def report_for(account, include_sleep):
    return REPORT[account] if include_sleep else REPORT[account] | {"sleep": ""}


def model_input(request, expected):
    assert not request.get("tools"), "report provider must not receive tool access"
    system, user = request["messages"]
    assert system["role"] == "system" and user["role"] == "user"
    assert all(isinstance(message["content"], str) for message in (system, user)), "text-only review"
    prompt = user["content"]
    account = expected["account"]
    other = "reader" if account == "mapper" else "mapper"
    for marker in (MEAL[account], PREFERENCE[account], FOCUS[account]):
        assert marker in prompt, "missing account-specific meal, preference or focus"
    for marker in (*SLEEP_NOTE.values(), COMMENT, MEAL[other], PREFERENCE[other], FOCUS[other], "data:image/"):
        assert all(marker not in message["content"] for message in (system, user)), "unnecessary source data"
    assert not any(photo in prompt for photo in expected["photos"]), "photo bytes outside report scope"
    facts = json.loads(prompt)["facts"]
    for key in ("current", "previous", "include_sleep", "water_goal"):
        assert facts[key] == expected["facts"][key], "preview statistics do not match provider input"


def serve_peer():
    from http.server import ThreadingHTTPServer
    import runpy
    import ssl

    common = runpy.run_path("common")
    credentials = json.loads(Path("keys").read_text())

    class ReviewPeer(common["Peer"]):
        def do_POST(self):
            try:
                self.review()
            except (AssertionError, KeyError, ValueError) as error:
                reason = str(error) if isinstance(error, AssertionError) else type(error).__name__
                print("review fixture rejected request", reason, flush=True)
                self.send_error(400)

        def review(self):
            assert self.path == "/v1/chat/completions" and self.connection.approved
            assert self.headers["Host"] == "models.example.invalid:8443"
            key = self.headers["Authorization"].removeprefix("Bearer ")
            account, model = credentials[key]
            expected = json.loads(Path("mode").read_text())
            size = int(self.headers["Content-Length"])
            assert 0 < size < 128 * 1024
            request = json.loads(self.rfile.read(size))
            assert account == expected["account"] and model == request["model"]
            model_input(request, expected)
            include_sleep = expected["facts"]["include_sleep"]
            marker = expected["response"]
            print(f"review {account} {marker}", flush=True)
            output = json.dumps(report_for(account, include_sleep)) if marker == "valid" else "fixture missing JSON"
            model += "-resolved"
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
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ReviewPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()


def preview(journal, *, start=START, end=END, include_sleep=True, status=200):
    sample = journal.json(REVIEWS + "/preview", status=status, params={
        "date_from": start.isoformat(),
        "date_until": end.isoformat(),
        "include_sleep": str(include_sleep).lower(),
    })
    if status == 200:
        sample["model_binding"] = journal.json("/wellness/settings")["model"]["binding"]
    return sample


def command(account, sample):
    from wellness_http import client_id

    current = sample["facts"]["current"]
    return {
        "client_id": client_id(),
        "period": "custom",
        "date_from": current["date_from"],
        "date_until": current["date_until"],
        "language": "zh" if account == "mapper" else "en",
        "include_sleep": sample["facts"]["include_sleep"],
        "source_digest": sample["source_digest"],
        "model_binding": sample["model_binding"],
        "focus": FOCUS[account],
    }


def generate(journal, account, sample, mode, events, photos, *, status=201):
    response = "valid" if status == 201 else "invalid"
    mode.write_text(json.dumps({
        "account": account,
        "facts": sample["facts"],
        "response": response,
        "photos": photos,
    }))
    before = events()
    body = command(account, sample)
    receipt = journal.json(REVIEWS, body, status=status)
    assert events() == [*before, f"review {account} {response}"]
    return body, receipt


def detail(journal, account, receipt, sample):
    from wellness_http import MODELS

    saved = journal.json(f"{REVIEWS}/{receipt['id']}")
    assert saved["id"] == receipt["id"] and saved["period"] == "custom"
    assert saved["model"] == MODELS[account] + "-resolved" and saved["created_at"]
    assert saved["include_sleep"] == sample["facts"]["include_sleep"] and saved["facts"] == sample["facts"]
    assert saved["report"] == report_for(account, saved["include_sleep"])
    return saved


def seed(owner, reader, ids, keys):
    from wellness_http import ENTRIES, PNG, SETTINGS, client_id, comment, configure, entry, grant, row_ids

    for account, journal in (("mapper", owner), ("reader", reader)):
        configure(journal, account, keys[account], supports_image=True)
        assert journal.json(SETTINGS, {
            "water_goal": GOAL[account],
            "preset": "custom",
            "preference": PREFERENCE[account],
            "revision": 0,
        }, method="PUT")["revision"] == 1
    png = b64encode(PNG).decode()
    meal = owner.json(ENTRIES, entry("lunch", START, "12:15", description=MEAL["mapper"], kcal=520, photo=png),
                      status=201)
    owner.json(ENTRIES, entry("water", START + timedelta(days=2), "09:30", water_ml=325), status=201)
    prev_day = START - timedelta(days=3)
    owner.json(ENTRIES, entry("breakfast", prev_day, "09:00", description="Previous fixture oatmeal"), status=201)
    owner.json(ENTRIES, entry("water", prev_day, "09:45", water_ml=300), status=201)
    peer_meal = reader.json(ENTRIES, entry("dinner", END, "19:10", description=MEAL["reader"], kcal=900), status=201)
    reader.json(ENTRIES, entry("water", END, "11:00", water_ml=1777), status=201)
    owner.json(SLEEP, {
        "client_id": client_id(),
        "kind": "night",
        "description": SLEEP_NOTE["mapper"],
        "quality": 4,
        "start_local": f"{START}T23:15",
        "end_local": f"{START + timedelta(days=1)}T06:45",
    }, status=201)
    reader.json(SLEEP, {
        "client_id": client_id(),
        "kind": "nap",
        "description": SLEEP_NOTE["reader"],
        "start_local": f"{START}T13:00",
        "end_local": f"{START}T13:40",
    }, status=201)
    grant(owner, ids["reader"], "reader", True)
    grant(reader, ids["mapper"], "mapper", True)
    assert row_ids(reader.listed("shared", START, ids["mapper"])) == {meal["id"]}
    assert peer_meal["id"] in row_ids(owner.listed("shared", END, ids["reader"]))
    note = comment(reader, meal, COMMENT)
    [visible] = owner.json(f"{ENTRIES}/{meal['id']}/comments")["items"]
    assert visible["id"] == note["id"] and visible["body"] == COMMENT
    image = owner.request(f"{ENTRIES}/{meal['id']}/photo")
    assert image.headers["Content-Type"] == "image/jpeg"
    return [png, b64encode(image.content).decode()]


def assert_fields(record, **expected):
    assert {key: record[key] for key in expected} == expected


def check_previews(owner, reader):
    facts = preview(owner)["facts"]
    assert facts["include_sleep"] is True and facts["water_goal"] == GOAL["mapper"]
    assert_fields(
        facts["current"], date_from=str(START), date_until=str(END), days=4, recorded_days=3,
        meal_days=1, water_days=1, sleep_days=1, meal_count=1, water_ml=325, water_count=1,
        lunch=1, kcal_count=1, kcal_low=520, kcal_high=520, sleep_minutes=450, night_minutes=450,
        nap_minutes=0, sleep_count=1, quality=4,
    )
    assert_fields(
        facts["previous"], date_from=str(START - timedelta(days=4)), date_until=str(START - timedelta(days=1)),
        days=4, recorded_days=1, meal_count=1, water_ml=300, breakfast=1, kcal_count=0, kcal_low=None, kcal_high=None,
    )
    assert facts["sample_count"] == 1 and facts["points"]
    without_sleep = preview(owner, include_sleep=False)["facts"]
    assert without_sleep["include_sleep"] is False
    assert_fields(without_sleep["current"], days=4, recorded_days=2, sleep_days=0, sleep_minutes=0, sleep_count=0)
    peer = preview(reader)["facts"]
    assert peer["water_goal"] == GOAL["reader"]
    assert_fields(
        peer["current"], days=4, recorded_days=2, meal_count=1, water_ml=1777,
        dinner=1, kcal_low=900, sleep_minutes=40, nap_minutes=40, night_minutes=0,
    )
    assert_fields(peer["previous"], recorded_days=0, kcal_low=None, quality=None)
    bound = START - timedelta(days=3659)
    maximum = preview(owner, start=bound, end=START)["facts"]
    assert maximum["current"]["days"] == maximum["previous"]["days"] == 3660
    preview(owner, start=bound - timedelta(days=1), end=START, status=422)
    print("PASS sparse day counts, equal comparison windows, optional sleep and private preview totals", flush=True)


def exercise(base, ids, keys, events, mode):
    from roundtrip import clients
    from wellness_http import ENTRIES, Journal, entry, row_ids

    _, owner_session, reader_session = clients(base + "/api", ("mapper", "reader"))
    with ExitStack() as stack:
        nonpublic = [key.encode() for key in keys.values()]
        owner = Journal(base, stack.enter_context(owner_session), nonpublic)
        reader = Journal(base, stack.enter_context(reader_session), nonpublic)
        photos = seed(owner, reader, ids, keys)
        check_previews(owner, reader)
        stale = preview(owner)
        assert re.fullmatch(r"[a-f0-9]{64}", stale["source_digest"])
        empty = preview(owner, start=END + timedelta(days=8), end=END + timedelta(days=11))
        assert empty["facts"]["current"]["recorded_days"] == 0
        assert owner.json(REVIEWS, command("mapper", empty), status=422)["detail"] == "wellness_review_empty"
        owner.json(ENTRIES, entry("water", START + timedelta(days=2), "10:15", water_ml=125), status=201)
        owner.json(REVIEWS, command("mapper", stale), status=409)
        sample = preview(owner)
        assert sample["source_digest"] != stale["source_digest"]
        assert preview(owner) == sample and sample["facts"]["current"]["water_ml"] == 450
        from wellness_http import configure
        configure(owner, "mapper", keys["mapper"], supports_image=False)
        owner.json(REVIEWS, command("mapper", sample), status=409)
        assert events() == ["ready"]
        configure(owner, "mapper", keys["mapper"], supports_image=True)
        reader.json(REVIEWS, command("reader", sample), status=409)
        assert events() == ["ready"] and not owner.json(REVIEWS)["items"] and not reader.json(REVIEWS)["items"]
        print("PASS empty, stale and cross-account previews make no model request", flush=True)

        body, owner_receipt = generate(owner, "mapper", sample, mode, events, photos)
        saved = detail(owner, "mapper", owner_receipt, sample)
        before = events()
        assert owner.json(REVIEWS, body, status=201) == owner_receipt
        owner.json(REVIEWS, body | {"focus": "Changed focus with a used key"}, status=409)
        assert events() == before and row_ids(owner.json(REVIEWS)["items"]) == {saved["id"]}

        peer_sample = preview(reader, include_sleep=False)
        _, peer_receipt = generate(reader, "reader", peer_sample, mode, events, photos)
        peer_saved = detail(reader, "reader", peer_receipt, peer_sample)
        assert peer_saved["facts"]["current"]["sleep_minutes"] == 0
        assert peer_saved["id"] != saved["id"]
        for actor, foreign in ((reader, saved), (owner, peer_saved)):
            target = f"{REVIEWS}/{foreign['id']}"
            actor.request(target, status=404)
            actor.request(target, method="DELETE", status=404)

        owner_without_sleep = preview(owner, include_sleep=False)
        _, error = generate(owner, "mapper", owner_without_sleep, mode, events, photos, status=502)
        assert error["detail"] == "wellness_reply_invalid"
        assert row_ids(owner.json(REVIEWS)["items"]) == {saved["id"]}
        _, second_receipt = generate(owner, "mapper", owner_without_sleep, mode, events, photos)
        second = detail(owner, "mapper", second_receipt, owner_without_sleep)
        assert [row["id"] for row in owner.json(REVIEWS)["items"]] == [second["id"], saved["id"]]
        assert row_ids(owner.json(REVIEWS, params={"before_id": second["id"]})["items"]) == {saved["id"]}
        assert row_ids(reader.json(REVIEWS)["items"]) == {peer_saved["id"]}
        for journal in (owner, reader):
            for item in journal.json(REVIEWS)["items"]:
                assert "facts" not in item and "report" not in item
        print("PASS actual model ID, idempotent retry, malformed reply and private saved review pagination", flush=True)

        owner.json(ENTRIES, entry("water", START + timedelta(days=3), "15:40", water_ml=220), status=201)
        fresh = preview(owner)
        assert fresh["facts"]["current"]["water_ml"] == 670
        assert owner.json(f"{REVIEWS}/{saved['id']}") == saved
        assert reader.json(f"{REVIEWS}/{peer_saved['id']}") == peer_saved
        before = events()
        assert owner.json(REVIEWS, body, status=201) == owner_receipt
        owner.request(f"{REVIEWS}/{saved['id']}", method="DELETE", status=204)
        owner.request(f"{REVIEWS}/{saved['id']}", status=404)
        assert row_ids(owner.json(REVIEWS)["items"]) == {second["id"]}
        assert row_ids(reader.json(REVIEWS)["items"]) == {peer_saved["id"]}
        assert preview(owner) == fresh and events() == before
        # A late retry cannot restore a deleted review, even without any
        # intervening change to its source diary or to the provider.
        original, receipt = generate(owner, "mapper", fresh, mode, events, photos)
        before = events()
        owner.request(f"{REVIEWS}/{receipt['id']}", method="DELETE", status=204)
        owner.json(REVIEWS, original, status=409)
        assert events() == before
        from wellness_http import client_id
        sleep = {"client_id": client_id(), "kind":"nap",
                 "start_local": f"{START}T14:00", "end_local":f"{START}T14:30"}
        new_rest = owner.json(SLEEP, sleep, status=201)
        assert owner.json(SLEEP, sleep, status=201) == new_rest
        owner.request(f"{SLEEP}/{new_rest['id']}", method="DELETE",
                      params={"revision":new_rest["revision"]}, status=204)
        owner.json(SLEEP, sleep, status=409)
        print("PASS model changes require reconfirmation, no repeat billing or deleted sleep replays")
        print("PASS report snapshots survive source edits and deletion leaves journal data intact", flush=True)


def main():
    from archive_http import cli
    from private_fixture import private_peer
    from private_models import DOMAIN, MOCK
    from restore import database, dump, restore, verify_lab
    from traffic_http import candidate, sql
    from wellness_http import MODELS, pins

    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        snapshot = root / "reference"
        restore(db, snapshot, dump("reference", snapshot))
        cli(db, root, "migrate", "up")
        ids = {
            account: int(sql(db, "SELECT id FROM users WHERE username='" + account + "'"))
            for account in MODELS
        }
        keys = {account: "lab-review-" + token_hex(24) for account in MODELS}
        peer = 'from runpy import run_path\nrun_path("scenario")["serve_peer"]()\n'
        documents = {
            "scenario": Path(__file__).read_bytes(),
            "common": MOCK.read_bytes(),
            "keys": json.dumps({key: [account, MODELS[account]] for account, key in keys.items()}).encode(),
            "token": b"unused",
        }
        with private_peer(root, DOMAIN, peer, documents) as (host, events, mode):
            files = root / "files"
            files.mkdir()
            with candidate(db, files, MODEL_PRIVATE_UPSTREAMS=json.dumps(pins(root, host, ids))) as base:
                exercise(base, ids, keys, events, mode)


if __name__ == "__main__":
    main()
