"""Astering short commands. One bounded, private Unix socket, no request logs."""
import json
import os
import signal
import socket
import struct
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SOCKET = Path("/run/astering-navigation/recognize.sock")
MODELS = Path("/models")
RATE = 16000
MAX_AUDIO = RATE * 2 * 15
# Four API requests, one shared capabilities probe and a Docker health check.
MAX_CONNECTIONS = 6


class Models:
    """Keep the original single inference slot. Control requests need no slot."""

    def __init__(self, recognizer, index):
        self.recognizer = recognizer
        self.index = index
        self.lock = threading.Lock()
        self.started = None

    def run(self, fn, *args):
        with self.lock:
            self.started = time.monotonic()
            try:
                return fn(*args)
            finally:
                self.started = None

    def ready(self):
        # A normal queue is healthy. An inference exceeding the Go-side
        # deadline is not, even if the socket is still accepting probes.
        started = self.started
        return started is None or time.monotonic() - started < 5

    def recognize(self, samples):
        stream = self.recognizer.create_stream()
        stream.accept_waveform(RATE, samples)
        self.recognizer.decode_stream(stream)
        return stream.result.text.strip().encode("utf-8")


def read_exact(connection, size):
    data = bytearray()
    while len(data) < size:
        chunk = connection.recv(size - len(data))
        if not chunk:
            raise ConnectionError
        data.extend(chunk)
    return data


def handle(connection, models):
    operation, size = struct.unpack("!cI", read_exact(connection, 5))
    if operation == b"S" and RATE // 5 <= size <= MAX_AUDIO and size % 2 == 0:
        import numpy as np

        pcm = read_exact(connection, size)
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        out = models.run(models.recognize, samples)
    elif operation == b"I" and 0 < size <= 960:
        text = read_exact(connection, size).decode("utf-8")
        if len(text) > 240:
            return
        out = json.dumps(models.run(models.index.match, text), allow_nan=False).encode("ascii")
    elif operation == b"H" and not size and models.ready():
        out = b"ready"
    else:
        return
    if len(out) <= 1024:
        connection.sendall(struct.pack("!I", len(out)) + out)


def respond(connection, models, slots):
    try:
        with connection:
            connection.settimeout(3)
            handle(connection, models)
    except (OSError, ValueError, RuntimeError):
        # Drop just this client. Never log the buffer or transcript.
        pass
    finally:
        slots.release()


def accept_requests(listener, models):
    # ThreadPoolExecutor alone has an unbounded queue. Limit accepted
    # connections as well, including partially received frames.
    slots = threading.BoundedSemaphore(MAX_CONNECTIONS)
    with ThreadPoolExecutor(max_workers=MAX_CONNECTIONS) as pool:
        while True:
            connection, _ = listener.accept()
            if not slots.acquire(blocking=False):
                connection.close()
                continue
            pool.submit(respond, connection, models, slots)


def healthcheck():
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(3)
        connection.connect(str(SOCKET))
        connection.sendall(struct.pack("!cI", b"H", 0))
        return read_exact(connection, 9) == struct.pack("!I", 5) + b"ready"


def serve():
    import sherpa_onnx
    from semantic import SemanticIndex

    os.umask(0o077)
    recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(MODELS / "encoder-epoch-99-avg-1.int8.onnx"),
        decoder=str(MODELS / "decoder-epoch-99-avg-1.onnx"),
        joiner=str(MODELS / "joiner-epoch-99-avg-1.int8.onnx"),
        tokens=str(MODELS / "tokens-cjk.txt"),
        decoding_method="modified_beam_search",
        max_active_paths=8,
        hotwords_file=str(Path(__file__).with_name("commands.txt")),
        hotwords_score=2.5,
        modeling_unit="cjkchar",
        num_threads=2,
        debug=False,
    )
    index = SemanticIndex(MODELS)
    if SOCKET.is_socket():
        SOCKET.unlink()
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(str(SOCKET))
        listener.listen(MAX_CONNECTIONS)
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        try:
            accept_requests(listener, Models(recognizer, index))
        finally:
            SOCKET.unlink(missing_ok=True)


if __name__ == "__main__":
    if "--check" in sys.argv:
        sys.exit(0 if healthcheck() else 1)
    serve()
