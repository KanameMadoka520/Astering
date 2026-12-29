"""Hold one S3 upload and check other chats from the same user on lab MinIO."""

from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.parse import urlsplit

from objects_conversations import DRIVE, attach, create, isolated, upload
from objects_http import BUCKET, ephemeral
from restore import database, dump, new, restore, session, verify_lab


SLOW = b"Only this object PUT waits for the test to release it.\n"
REMOVED = b"The other conversation removes its draft while the PUT waits.\n"
PICKED = b"A third conversation chooses this existing Drive file.\n"
MERGE_FIRST = b"First upload must apply after the other changes.\n"
MERGE_SECOND = b"Second upload must survive the first upload's late completion.\n"
MERGE_PICKED = b"From-Drive addition must survive the late upload.\n"
MERGE_REMOVED = b"Removed draft must stay absent after the late upload.\n"
ENDPOINT = "ASTERING_FILES_S3_ENDPOINT"


@contextmanager
def pause_upload(options, wait_on):
    target = urlsplit(options[ENDPOINT])
    assert target.scheme == "http" and target.hostname and target.port
    held, release = Event(), Event()
    puts = []

    class Forward(BaseHTTPRequestHandler):
        def forward(self):
            assert urlsplit(self.path).path.startswith(f"/{BUCKET}/files/")
            assert self.headers["Authorization"].startswith("AWS4-HMAC-SHA256 ")
            length = int(self.headers.get("Content-Length", 0))
            assert 0 <= length <= 256 and not self.headers.get("Transfer-Encoding")
            body = self.rfile.read(length) if length else None
            if self.command == "PUT":
                puts.append((self.path, body))
                if body == wait_on:
                    held.set()
                    assert release.wait(10), "test did not release its held PUT"
            with closing(HTTPConnection(target.hostname, target.port, timeout=6)) as connection:
                # The original signed Host and path must reach the real temporary bucket.
                connection.request(self.command, self.path, body, dict(self.headers))
                response = connection.getresponse()
                payload = response.read()
                self.send_response_only(response.status)
                for key, value in response.getheaders():
                    if key.lower() not in ("connection", "transfer-encoding"):
                        self.send_header(key, value)
                self.end_headers()
                if payload:
                    self.wfile.write(payload)

        do_PUT = do_GET = do_HEAD = do_DELETE = forward

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Forward) as server:
        worker = Thread(target=server.serve_forever)
        worker.start()
        try:
            switched = {**options, ENDPOINT: f"http://127.0.0.1:{server.server_port}"}
            yield switched, held, release, puts
        finally:
            release.set()
            server.shutdown()
            worker.join(timeout=3)


def independent_chats(db, files, options, mc):
    with pause_upload(options, SLOW) as (switched, held, release, _), new(db, files, objects=switched) as base:
        owner = session(base, "mapper")
        peer = session(base, "mapper")
        slow = create(owner, "Conversation waiting for S3")
        removable = create(peer, "Conversation removing a draft")
        picker = create(peer, "Conversation choosing an existing file")
        removal = upload(peer, removable, "remove.txt", REMOVED, "text/plain")
        draft = f"{removable}/attachments/{removal['id']}"
        picked = peer(DRIVE, files={"file": ("choose.txt", PICKED, "text/plain")}).json()["file_id"]
        assert peer(draft).content == REMOVED

        with ThreadPoolExecutor(max_workers=3) as pool:
            pending = pool.submit(upload, owner, slow, "wait.txt", SLOW, "text/plain")
            try:
                assert held.wait(6), "slow upload never reached the local S3 gate"
                remove = pool.submit(peer, draft, method="DELETE", code=204)
                select = pool.submit(attach, peer, picker, picked)
                done, _ = wait([remove, select], timeout=3)
                assert not pending.done(), "held PUT unexpectedly finished"
                print(f"While S3 PUT was held: draft removal completed={remove in done}, "
                      f"from-Drive attachment completed={select in done}")
            finally:
                release.set()
            fresh = pending.result(timeout=12)
            assert remove.result(timeout=12).status_code == 204
            selected = select.result(timeout=12)

        assert selected["drive_file_id"] == picked
        assert peer(f"{picker}/attachments/{selected['id']}").content == PICKED
        peer(draft, code=404)
        assert owner(f"{slow}/attachments/{fresh['id']}").content == SLOW
        originals = {removal["drive_file_id"]: REMOVED, picked: PICKED, fresh["drive_file_id"]: SLOW}
        isolated(files, mc, originals)
        print("Verified settled draft state, three MinIO objects, and zero local numeric originals")
        assert done == {remove, select}, "same-account chats waited for an unrelated S3 upload"
        print("PASS both same-account draft changes finished before releasing the held S3 upload")
        return originals


def same_chat(db, files, options, mc, earlier):
    with pause_upload(options, MERGE_FIRST) as (switched, held, release, puts), new(db, files, objects=switched) as base:
        owner = session(base, "mapper")
        peer = session(base, "mapper")
        chat = create(owner, "Conversation merging draft changes")
        removed = upload(owner, chat, "removed.txt", MERGE_REMOVED, "text/plain")
        stale = f"{chat}/attachments/{removed['id']}"
        picked = peer(DRIVE, files={"file": ("choose-merge.txt", MERGE_PICKED, "text/plain")}).json()["file_id"]
        title = "Updated while the first upload was pending"

        def update_draft():
            second = upload(peer, chat, "second.txt", MERGE_SECOND, "text/plain")
            chosen = attach(peer, chat, picked)
            peer(stale, method="DELETE", code=204)
            renamed = peer(chat + "/title", body={"title": title}, code=None)
            assert renamed.status_code in (200, 201)
            return second, chosen

        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = pool.submit(upload, owner, chat, "first.txt", MERGE_FIRST, "text/plain")
            try:
                assert held.wait(6) and not pending.done()
                change = pool.submit(update_draft)
                done, _ = wait([change], timeout=3)
                if change in done:
                    second, chosen = change.result()
                    before = peer(chat).json()
                    assert before["title"] == title
                    assert {row["id"] for row in before["draft_attachments"]} == {second["id"], chosen["id"]}
                assert not pending.done()
            finally:
                release.set()
            first = pending.result(timeout=12)
            second, chosen = change.result(timeout=12)

        assert change in done, "other updates to the uploading conversation waited for S3"
        expected = {first["id"]: MERGE_FIRST, second["id"]: MERGE_SECOND, chosen["id"]: MERGE_PICKED}
        assert len(expected) == 3 and chosen["drive_file_id"] == picked
        state = owner(chat).json()
        assert state["title"] == title
        assert {row["id"] for row in state["draft_attachments"]} == expected.keys()
        for key, payload in expected.items():
            assert owner(f"{chat}/attachments/{key}").content == payload
        peer(stale, code=404)

        originals = {removed["drive_file_id"]: MERGE_REMOVED, picked: MERGE_PICKED,
                     first["drive_file_id"]: MERGE_FIRST, second["drive_file_id"]: MERGE_SECOND}
        assert sorted(puts) == sorted((f"/{BUCKET}/files/{key}", payload) for key, payload in originals.items())
        isolated(files, mc, earlier | originals)
        print("PASS late upload merged with a second upload, Drive selection, draft removal and rename; each original had exactly one PUT")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory(prefix="astering-chat-object-lock-") as temporary, ephemeral() as (options, mc):
        root = Path(temporary)
        files = root / "files"
        files.mkdir()
        snapshot = root / "baseline.pgdump"
        restore(db, snapshot, dump("reference", snapshot))
        earlier = independent_chats(db, files, options, mc)
        same_chat(db, files, options, mc, earlier)
