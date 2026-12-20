"""Control and framing tests. No weights, accounts or audio required."""
import socket
import struct
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor

import worker
from vocabulary import prepare_tokens


class VocabularyTests(unittest.TestCase):
    source = "<blk> 0\n▁看 1\n▁板 2\n▁word 3\ns 4\n▁， 5\n"

    def test_only_han_word_starts_change(self):
        self.assertEqual(
            prepare_tokens(self.source, ["看板"]),
            "<blk> 0\n看 1\n板 2\n▁word 3\ns 4\n▁， 5\n",
        )

    def test_invalid_terms_or_changes_to_indices_stop_the_build(self):
        for words in [[], ["看板", "看板"], ["看"], ["日历"], ["看板:7"]]:
            with self.assertRaises(ValueError):
                prepare_tokens(self.source, words)
        for extra in ("看 6\n", "板子 5\n", "▁的 7\n"):
            with self.assertRaises(ValueError):
                prepare_tokens(self.source + extra, ["看板"])


def query(pool, slots, models, operation, data=b""):
    client, server = socket.socketpair()
    client.settimeout(2)
    if not slots.acquire(blocking=False):
        client.close()
        server.close()
        raise RuntimeError("no test connection slot")
    client.sendall(struct.pack("!cI", operation, len(data)) + data)
    client.shutdown(socket.SHUT_WR)
    pool.submit(worker.respond, server, models, slots)
    return client


def reply(client):
    with client:
        size, = struct.unpack("!I", worker.read_exact(client, 4))
        return bytes(worker.read_exact(client, size))


class BlockingIndex:
    def __init__(self):
        self.started = threading.Event()
        self.finish = threading.Event()
        self.calls = 0

    def match(self, text):
        self.calls += 1
        self.started.set()
        if not self.finish.wait(3):
            raise RuntimeError("test timed out")
        return {"page": text}


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.index = BlockingIndex()
        self.models = worker.Models(None, self.index)
        self.slots = threading.BoundedSemaphore(worker.MAX_CONNECTIONS)
        self.pool = ThreadPoolExecutor(max_workers=worker.MAX_CONNECTIONS)

    def tearDown(self):
        self.index.finish.set()
        self.pool.shutdown()
        self.assertTrue(all(self.slots.acquire(blocking=False) for _ in range(worker.MAX_CONNECTIONS)))

    def request(self, operation, data=b""):
        return query(self.pool, self.slots, self.models, operation, data)

    def test_control_frames_do_not_wait_for_busy_model(self):
        pending = [self.request(b"I", b"home") for _ in range(4)]
        self.assertTrue(self.index.started.wait(1))
        try:
            checks = [self.request(b"H"), self.request(b"H")]
            self.assertEqual([reply(client) for client in checks], [b"ready", b"ready"])
            self.assertEqual(self.index.calls, 1)
        finally:
            self.index.finish.set()
            for client in pending:
                self.assertEqual(reply(client), b'{"page": "home"}')
        self.assertEqual(self.index.calls, 4)

    def test_stalled_inference_is_not_ready(self):
        self.models.started = time.monotonic() - 6
        with self.request(b"H") as client:
            self.assertEqual(client.recv(1), b"")
        self.models.started = None
        self.assertEqual(reply(self.request(b"H")), b"ready")

    def test_bad_frame_and_early_disconnect_release_their_slots(self):
        with self.request(b"I", "字".encode() * 241) as client:
            self.assertEqual(client.recv(1), b"")
        self.request(b"H").close()
        self.assertEqual(self.index.calls, 0)
        self.assertEqual(reply(self.request(b"H")), b"ready")


if __name__ == "__main__":
    unittest.main()
