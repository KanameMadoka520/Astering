"""Restart the ordinary Rust server over disposable SDK-056 receipts.

Run from repository root with tools/rewrite/lab run python3 -Bu
server/crates/conversations/tests/legacy/standalone.py. The model endpoint is
a reserved loopback port with no listener. No credentials enter test output.
"""
from hashlib import sha256
import os
from pathlib import Path
import socket
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[5] / "tools/rewrite"))
from agent_lifecycle import API, KEY, command
from restore import database, dump, new, out, psql, restore, verify_lab

RUN = "/ai/run"


def snapshot(files, *requests):
    expected = {sha256(row["request_id"].encode()).hexdigest() for row in requests}
    private = [KEY.encode(), b"CONNECTION_UNAVAILABLE"]
    for row in requests:
        private.extend([row["request_id"].encode(), row["message"].encode()])
    conversations = files / ".tcymc-ai/conversations"
    assert not list(conversations.glob("*/*.enc"))
    result = {}
    for folder in conversations.glob("*/.run-receipts"):
        assert not folder.is_symlink() and folder.stat().st_mode & 0o077 == 0
        for path in folder.iterdir():
            assert path.is_file() and not path.is_symlink()
            assert path.stat().st_mode & 0o077 == 0
            if path.name == ".owner.lock":
                continue
            assert path.name in expected
            data = path.read_bytes()
            assert all(value not in data for value in private)
            result[path] = sha256(data).digest()
    assert {path.name for path in result} == expected
    return result


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database("a") as db, socket.socket() as guard:
        guard.bind(("127.0.0.1", 0))
        files, archive = Path(work) / "files", Path(work) / "dump"
        files.mkdir()
        restore(db, archive, dump("reference", archive))
        counts = "SELECT (SELECT count(*) FROM tasks),(SELECT count(*) FROM task_comments),(SELECT count(*) FROM projects)"
        initial = out(*psql, db, "-c", counts)
        unset, selected = command("unattended", "write"), command("unattended", "write")
        with new(db, files) as base:
            api = API(base, "mapper", "visitor")
            for peer in [False, True]:
                setup = api.request(RUN, unset, peer=peer)
                assert setup["error_code"] == "CONNECTION_UNAVAILABLE"
            api.setup(guard.getsockname()[1])
            reply = api.request(RUN, selected)
            assert reply.get("error_code") and not reply.get("operations")
            original = snapshot(files, unset, selected)
            assert len(original) == 3 and len(set(original.values())) == 3
        with new(db, files) as base:
            # Keep both original login sessions through the restart.
            api.base = base
            assert api.request(RUN, unset, peer=True) == setup
            api.request(RUN, unset, status=409)
            assert api.request(RUN, selected) == reply
            api.request(RUN, {**selected, "message": "changed"}, status=409)
            api.request(RUN, {**selected, "connection_id": "missing"}, status=400)
            with socket.socket() as other:
                other.bind(("127.0.0.1", 0))
                api.setup(other.getsockname()[1])
                api.request(RUN, selected, status=409)
                api.setup(guard.getsockname()[1])
            assert api.request(RUN, selected) == reply
            fresh = API(base, "mapper", "visitor")
            fresh.request(RUN, selected, status=409)
            fresh.request(RUN, unset, peer=True, status=409)
            assert snapshot(files, unset, selected) == original
        assert initial == out(*psql, db, "-c", counts)
    print("SDK-056 restart passed. Three unchanged encrypted receipts, two users, no business writes.")


if __name__ == "__main__":
    main()
