"""Control and framing tests. No weights, accounts or audio required."""
from importlib.util import find_spec
import socket
import struct
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor

import worker
from vocabulary import prepare_tokens


@unittest.skipUnless(find_spec("numpy"), "Run in the recognition image for audio processing tests")
class SignalTests(unittest.TestCase):
    def test_silence_and_constant_noise_do_not_reach_the_decoder(self):
        import numpy as np

        noise = np.random.default_rng(42).integers(-128, 128, worker.RATE, dtype="<i2")
        for signal in [bytes(3200), noise.tobytes(), bytes(9600) + noise.tobytes() + bytes(6400)]:
            self.assertIsNone(worker.speech_samples(signal))

    def test_bounded_linear_gain_does_not_change_loud_audio(self):
        import numpy as np

        for peak, gain in [(64, 16), (512, 4), (2048, 1), (32767, 1)]:
            data = np.repeat(np.array([0, -peak, peak // 4, peak // 2, peak, 0], dtype="<i2"), 1600)
            samples = worker.speech_samples(data.tobytes())
            np.testing.assert_array_equal(samples, data.astype(np.float32) * gain / 32768)
            self.assertEqual(samples.dtype, np.float32)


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

    def test_selectable_models_and_skippable_previews(self):
        self.assertEqual(reply(self.request(b"C")), b"live")
        self.models.alternate = object()
        self.assertEqual(reply(self.request(b"C")), b"live-x2")
        pending = self.request(b"I", b"home")
        self.assertTrue(self.index.started.wait(1))
        try:
            self.assertEqual(self.models.run(lambda: b"second", preview=True), b"")
            self.assertEqual(reply(self.request(b"C")), b"live-x2")
        finally:
            self.index.finish.set()
            self.assertEqual(reply(pending), b'{"page": "home"}')
        self.assertEqual(self.models.run(lambda: b"next", preview=True), b"next")

    def test_malformed_audio_fails_closed(self):
        for operation in (b"S", b"P", b"Q", b"Z", b"C", b"!"):
            with self.request(operation, b"odd") as client:
                try:
                    self.assertEqual(client.recv(1), b"")
                except ConnectionResetError:
                    # The bad payload is deliberately left unread.
                    pass

    def test_bad_frame_and_early_disconnect_release_their_slots(self):
        with self.request(b"I", "字".encode() * 241) as client:
            self.assertEqual(client.recv(1), b"")
        self.request(b"H").close()
        self.assertEqual(self.index.calls, 0)
        self.assertEqual(reply(self.request(b"H")), b"ready")


if __name__ == "__main__":
    unittest.main()
