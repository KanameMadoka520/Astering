"""Verify complete and paged conversation reads through one real, private service."""

import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

from conversation_scale import turn
from restore import database, dump, new, restore, verify_lab
from storage_conversations import Corpus, chat
from storage_scale import register
from traffic_http import request

PATH = "/v2/ai/conversations/"
WINDOW = "/history-window"


def seed(corpus, number, length, *, final="completed", title="Atlas", compacting=False, **state):
    instant = datetime(2026, 12, 27, tzinfo=timezone.utc) + timedelta(days=number)
    turns = [turn(number, i, instant + timedelta(minutes=i)) for i in range(1, length + 1)]
    if turns:
        turns[-1]["status"] = final
    if number == 1:
        turns[0]["attachments"] = [
            {"id": "b" * 64, "mime": "image/png", "size": 1, "name": "photo.png"}
        ]
    row = {
        "id": chat(number),
        "created": instant.isoformat(),
        "updated": instant.isoformat(),
        "title": title,
        "turns": turns,
        "read_through_reply_id": "",
        "contexts": [[{"role": "user", "content": "private-model-input"}]] * length,
        "compacting": compacting,
        **state,
        "unpublished": "private-organization-field",
    }
    nonce = os.urandom(12)
    secret = corpus.storage.encrypt(
        nonce,
        json.dumps(row, ensure_ascii=False).encode(),
        f"conversation:{corpus.owner}:{chat(number)}".encode(),
    )
    corpus.path(number).write_bytes(nonce + secret)


def read(host, sid, number=1, suffix=WINDOW, status=200):
    response = request(host, PATH + chat(number) + suffix, status, token=sid)
    assert "no-store" in response.headers["Cache-Control"]
    assert b"private-model-input" not in response.content
    assert b"private-organization-field" not in response.content
    return response.json()


def check(host, sid, other):
    assert request(host, "/v2/info", token=sid).json()["conversation_history_window"] is True
    spec = request(host, "/v2/schemas/ConversationHistoryWindow.json")
    assert set(spec.json()["required"]) == {
        "mode",
        "conversation",
        "total_turns",
        "start",
        "revision",
    }
    path = PATH + chat(1)
    request(host, path + WINDOW, 401)
    read(host, other, 2, status=404)
    initial = read(host, sid)
    assert (initial["mode"], initial["total_turns"], initial["start"]) == ("window", 1000, 984)
    version = initial["revision"]
    assert re.fullmatch("[0-9a-f]{64}", version)
    foreign = read(host, other)
    assert foreign["mode"] == "full" and foreign["conversation"]["title"] == "Other"
    assert len(foreign["conversation"]["turns"]) == 1
    full = read(host, sid, suffix="")
    assert len(full["turns"]) == 1000 and full["unread"] is True
    assert full["storage"]["attachment_count"] == 1 and full["storage"]["missing_count"] == 1
    assert {**full, "turns": full["turns"][-16:]} == {
        **initial["conversation"],
        "$schema": full["$schema"],
    }
    cursor = full["latest_reply_id"]
    assert cursor and initial["conversation"]["latest_reply_id"] == cursor
    # Reading an old page never acknowledges a reply. All three metadata writes
    # below must leave the absolute coordinates and turn generation untouched.
    receipt = request(host, path + "/read", token=sid, data={"through_reply_id": cursor})
    assert receipt.json()["unread"] is False
    request(host, path + "/title", 201, token=sid, data={"title": "Resurvey"})
    request(host, path + "/organization", 201, token=sid, data={"pinned": True})
    for start, limit in ((0, 40), (499, 1), (500, 33), (982, 17), (999, 40)):
        result = read(host, sid, suffix=WINDOW + f"?start={start}&limit={limit}&revision={version}")
        assert result["revision"] == version and result["start"] == start
        row = result["conversation"]
        assert row["unread"] is False and row["pinned"] is True and row["title"] == "Resurvey"
        assert row["turns"] == full["turns"][start : start + limit]
    assert read(host, sid, suffix=WINDOW + "?limit=1")["start"] == 999
    for bad in (
        "start=0",
        "limit=0",
        "limit=41",
        "start=-1",
        "limit=1&limit=2",
        "offset=0",
        f"revision={version}",
        f"start=1000&revision={version}",
        "start=1&revision=abc",
        f"start=0&revision={version.upper()}",
        f"start=18446744073709551615&revision={version}",
    ):
        assert (
            read(host, sid, suffix=WINDOW + "?" + bad, status=400)["detail"]
            == "invalid_conversation_window"
        )
    for number in (2, 3, 4, 5, 6, 9, 10):
        result = read(host, sid, number)
        body = read(host, sid, number, "")
        assert result["mode"] == "full" and result["revision"] == "" and result["start"] == 0
        assert result["total_turns"] == len(body["turns"])
        assert body == {**result["conversation"], "$schema": body["$schema"]}
    assert read(host, sid, 7)["start"] == 184
    summarized = read(host, sid, 8)
    assert summarized["mode"] == "window" and summarized["start"] == 184
    assert summarized["conversation"]["compactions"][0]["through"] == 195
    assert summarized["conversation"]["compact_progress"]["batches"] == 2
    # Cursors never grant access to data. Both a different history and a short
    # history refuse to merge pages from a previously observed generation.
    for number in (2, 7):
        conflict = read(host, sid, number, WINDOW + f"?start=0&revision={version}", 409)
        assert conflict["detail"] == "conversation_history_changed"
    print(
        "full and recent parity, 5 offsets, read/title/pin, cross-account isolation and invalid pages passed"
    )
    return version


def main():
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = root / "files"
        files.mkdir()
        with new(db, files, enable_registration=True) as host:
            uid, sid = register(host)
            uid2, other = register(host)
        records, other_records = Corpus(files, uid), Corpus(files, uid2)
        seed(records, 1, 1000)
        seed(records, 2, 0)
        seed(records, 3, 199)
        seed(records, 4, 200, final="failed")
        seed(records, 5, 200, final="running")
        seed(records, 6, 200, compacting=True)
        seed(records, 7, 200)
        done = {"through": 195, "summary": "已核对前期标高。", "created": "2026-12-29T00:01:00Z"}
        progress = {"batch": 2, "batches": 2}
        seed(records, 8, 200, compactions=[done], compact_progress=progress)
        seed(records, 9, 200, compact_progress=progress)
        seed(
            records,
            10,
            200,
            compactions=[done],
            compact_progress=progress,
            compact_error="INTERRUPTED",
        )
        seed(other_records, 1, 1, title="Other")
        with new(db, files) as host:
            generation = check(host, sid, other)
        with new(db, files) as host:
            assert read(host, sid)["revision"] == generation
        # Simulate another completed turn on disk while the service is stopped.
        seed(records, 1, 1001)
        with new(db, files) as host:
            stale = WINDOW + "?start=400&revision=" + generation
            assert (
                read(host, sid, suffix=stale, status=409)["detail"]
                == "conversation_history_changed"
            )
            current = read(host, sid)
            assert current["revision"] != generation and current["total_turns"] == 1001
            assert len(read(host, sid, suffix="")["turns"]) == 1001
        print("stable restart, changed-history conflict and full SDK read passed")


if __name__ == "__main__":
    main()
