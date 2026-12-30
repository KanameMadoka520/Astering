"""Self-hosted Planka migration with a fixed, private TLS fixture."""

from collections import Counter
import json
import os
from pathlib import Path
import secrets
import struct
from tempfile import TemporaryDirectory
import time
import zlib

import requests
from private_fixture import private_peer
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

MOCK = Path(__file__).with_name("providers") / "planka_peer.py"
DOMAIN = "planka.example.invalid"
API = "https://" + DOMAIN + ":8443/archive/api"
STATUS = "/migration/planka/status"
START = "/migration/planka/migrate"


def inputs(token):
    root = ROOT / "compat/v81/pkg/modules/migration/planka/testdata"

    def chunk(name, data):
        return (
            struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))
        )

    header = struct.pack(">2I5B", 8, 8, 8, 2, 0, 0, 0)
    rgb = (b"\x00" + b"\x00\x88\xff" * 8) * 8
    photo = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rgb))
        + chunk(b"IEND", b"")
    )
    names = dict(
        projects="projects",
        archived="list_1003_cards",
        comments="card_2000_comments",
        board10="board_10",
        board11="board_11",
        board20="board_20",
    )
    return {
        "token": token.encode(),
        "cover": photo,
        **{k: (root / (v + ".json")).read_bytes() for k, v in names.items()},
    }


def exercise(db, work, host, token, events, mode):
    files = work / "files"
    files.mkdir()
    owner = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    assert owner > 0
    policy = dict(user_id=owner, api_url=API, address=host, ca_pem=(work / "ca.crt").read_text())
    body = dict(token=token, url=API)
    with candidate(
        db,
        files,
        PLANKA_PRIVATE_UPSTREAM=json.dumps(
            dict(policy, ca_pem=(work / "untrusted.crt").read_text())
        ),
    ) as base:
        request, _ = clients(base + "/api", ("mapper",))
        result = request(START, body, status=400)
        assert result["code"] == 14204 and events() == ["ready"]
    with candidate(db, files, PLANKA_PRIVATE_UPSTREAM=json.dumps(policy)) as base:
        request, actor, peer = clients(base + "/api", ("mapper", "reader"))

        def start(data, code, who=actor):
            res = who.post(base + "/api/v2" + START, json=data, timeout=12, allow_redirects=False)
            assert res.status_code == code, (res.status_code, code, events())
            assert token not in res.text and DOMAIN not in res.text and host not in res.text
            return res.json() if res.content else None

        before = int(sql(db, "SELECT count(*) FROM projects"))
        assert request(STATUS)["id"] == 0
        with requests.Session() as visitor:
            visitor.trust_env = False
            start(body, 401, visitor)
        start(body, 400, peer)
        for value in [
            API + "/",
            API.replace("/archive", "/other"),
            API + "?override=1",
            API.replace("https:", "http:"),
        ]:
            start(dict(body, url=value), 400)
        assert events() == ["ready"]
        mode.write_text("redirect")
        assert start(body, 400)["code"] == 14204 and events() == ["ready", "identity"]
        assert request(STATUS)["id"] == 0
        print("PASS anonymous, foreign user, target mismatch, wrong issuer and redirect refused")

        def wait(previous):
            for _ in range(140):
                row = request(STATUS)
                assert token not in str(row) and DOMAIN not in str(row)
                assert row["id"] > previous
                if row["finished_at"] != "0001-01-01T00:00:00Z":
                    assert not row["error_kind"], (row["error_kind"], events())
                    return row["id"]
                time.sleep(0.075)
            raise TimeoutError("Planka import")

        mode.write_text("hold")
        start(body, 200)
        try:
            for _ in range(100):
                if events()[-1] == "projects":
                    break
                time.sleep(0.035)
            else:
                raise TimeoutError("Expected project list")
            seen = events()
            assert start(body, 412)["code"] == 14005 and events() == seen
            assert request(STATUS, who=peer)["id"] == 0
        finally:
            mode.write_text("normal")
        receipt = wait(0)
        assert int(sql(db, "SELECT count(*) FROM projects")) == before + 5
        assert request(STATUS, who=peer)["id"] == 0
        task = int(
            sql(
                db,
                """SELECT t.id FROM tasks t JOIN projects p ON t.project_id=p.id
             JOIN task_attachments a ON a.task_id=t.id AND a.id=t.cover_image_attachment_id
             WHERE p.title='Board A' AND t.description LIKE '%Estimate%'""",
            )
        )
        path = f"/tasks/{task}"
        assert "Base Group" in request(path)["description"]
        request(path, who=peer, status=403)
        replies = sql(db, f"SELECT comment FROM task_comments WHERE task_id={task} ORDER BY id")
        assert "Other Person" in replies and "Reply from me" in replies
        assert (
            int(
                sql(
                    db,
                    """SELECT count(*) FROM tasks t JOIN task_buckets tb ON tb.task_id=t.id
          JOIN buckets b ON b.id=tb.bucket_id JOIN projects p ON t.project_id=p.id
          WHERE p.title='Board A' AND t.done AND b.title='Archive'""",
                )
            )
            > 0
        )
        rows = Counter(events())
        assert rows["identity"] == 3 and rows["projects"] == 1 and not rows["logout"]
        for item in [
            "board10",
            "board11",
            "board20",
            "cover",
            "missing",
            "comments",
            "comments-end",
            "archived",
            "archived-end",
        ]:
            assert rows[item] == 1, (item, rows)
        print(
            "PASS SDK-117 exclusive import, 5 projects, paged archive, two comments, cover and no read-through"
        )
        mode.write_text("password")
        start(dict(url=API, username="fixture", password=token), 200)
        second = wait(receipt)
        rows = Counter(events())
        assert second > receipt and rows["login"] == rows["logout"] == 2
        assert not rows["unexpected"] and rows["projects"] == 2
        assert int(sql(db, "SELECT count(*) FROM projects")) == before + 10
        print(
            "PASS password probe and job close both temporary sessions; key and cookie never leave the approved paths"
        )

    with candidate(db, files) as base:
        req, _ = clients(base + "/api", ("mapper",))
        assert req(STATUS)["id"] == second
        assert "Base Group" in req(path)["description"]
    print("PASS imported data persists without a private route after restart")


def main():
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "snapshot"
        restore(db, pg, dump("reference", pg))
        token = secrets.token_hex(32)
        with private_peer(root, DOMAIN, MOCK.read_text(), inputs(token)) as (host, events, mode):
            exercise(db, root, host, token, events, mode)


if __name__ == "__main__":
    main()
