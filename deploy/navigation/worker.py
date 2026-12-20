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

    def __init__(self, recognizer, index, alternate=None):
        self.recognizer = recognizer
        self.alternate = alternate
        self.index = index
        self.lock = threading.Lock()
        self.started = None
        self.waiting = 0
        self.queue = threading.Lock()

    def run(self, fn, *args, preview=False):
        # An interim is expendable. Don't queue it behind a final result,
        # or allow repeated previews to starve another person's command.
        with self.queue:
            if preview:
                if self.waiting or not self.lock.acquire(blocking=False):
                    return b""
            else:
                self.waiting += 1
        if not preview:
            self.lock.acquire()
            with self.queue:
                self.waiting -= 1
        self.started = time.monotonic()
        try:
            return fn(*args)
        finally:
            self.started = None
            self.lock.release()

    def ready(self):
        # A normal queue is healthy. An inference exceeding the Go-side
        # deadline is not, even if the socket is still accepting probes.
        started = self.started
        return started is None or time.monotonic() - started < 5

    def recognize(self, samples, alternate):
        recognizer = self.alternate if alternate else self.recognizer
        if recognizer is None:
            raise ValueError("Unavailable voice model")
        stream = recognizer.create_stream()
        stream.accept_waveform(RATE, samples)
        recognizer.decode_stream(stream)
        return stream.result.text.strip().encode("utf-8")


def read_exact(connection, size):
    data = bytearray()
    while len(data) < size:
        chunk = connection.recv(size - len(data))
        if not chunk:
            raise ConnectionError
        data.extend(chunk)
    return data


def speech_samples(pcm):
    """Return one mono float buffer. Never change the audio sent to a provider."""
    import numpy as np

    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32)
    peak = max(abs(samples.min()), samples.max())
    if peak < 12:
        return None

    # Do not amplify steady room noise into hallucinated commands. Ignore
    # digital silence on either side, then compare the energy of 20 ms frames.
    # Skip this check on very short clips with too few frames to compare.
    width = RATE // 50
    frames = samples[:len(samples) // width * width].reshape(-1, width)
    power = np.mean(np.square(frames), axis=1)
    power = np.sort(power[power >= power.max() * (0.015 ** 2)])
    if len(power) >= 8:
        margin = len(power) // 10
        if power[-1 - margin] <= power[margin] * 1.6:
            return None

    # One gain for the whole utterance preserves the contrast between
    # syllables and pauses. Only lift peaks below -24 dBFS, by at most
    # 24 dB. Small gain changes on normal speech hurt short proper names.
    gain = min(16.0, max(1.0, 2048.0 / float(peak)))
    samples *= gain / 32768
    return samples


def handle(connection, models):
    operation, size = struct.unpack("!cI", read_exact(connection, 5))
    if operation in (b"S", b"Z", b"P", b"Q") and RATE // 5 <= size <= MAX_AUDIO and size % 2 == 0:
        import numpy as np

        samples = speech_samples(read_exact(connection, size))
        if samples is None:
            connection.sendall(struct.pack("!I", 0))
            return
        # A tap can put the first consonant right at the edge of the
        # encoder window. Supply left context without waiting in real time.
        if operation in (b"S", b"P"):
            samples = np.pad(samples, (RATE * 240 // 1000, 0))
        out = models.run(
            models.recognize, samples, operation in (b"Z", b"Q"),
            preview=operation in (b"P", b"Q"),
        )
    elif operation == b"I" and 0 < size <= 960:
        text = read_exact(connection, size).decode("utf-8")
        if len(text) > 240:
            return
        out = json.dumps(models.run(models.index.match, text), allow_nan=False).encode("ascii")
    elif operation == b"H" and not size and models.ready():
        out = b"ready"
    elif operation == b"C" and not size and models.ready():
        out = b"live-x2" if models.alternate is not None else b"live"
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


def load_recognizer(path, paths, score):
    import sherpa_onnx

    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(path / "encoder-epoch-99-avg-1.int8.onnx"),
        decoder=str(path / "decoder-epoch-99-avg-1.onnx"),
        joiner=str(path / "joiner-epoch-99-avg-1.int8.onnx"),
        tokens=str(path / "tokens-cjk.txt"),
        decoding_method="modified_beam_search",
        max_active_paths=paths,
        hotwords_file=str(Path(__file__).with_name("commands.txt")),
        hotwords_score=score,
        modeling_unit="cjkchar",
        # A second inference thread on the 2-vCPU worker contends with
        # audio handling and gives worse tails for short utterances.
        num_threads=1,
        debug=False,
    )


def serve():
    from semantic import SemanticIndex

    os.umask(0o077)
    recognizer = load_recognizer(MODELS, 8, 3.4)
    clear = MODELS / "clear"
    alternate = load_recognizer(clear, 6, 2.5) if clear.is_dir() else None
    index = SemanticIndex(MODELS)
    if SOCKET.is_socket():
        SOCKET.unlink()
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(str(SOCKET))
        listener.listen(MAX_CONNECTIONS)
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        try:
            accept_requests(listener, Models(recognizer, index, alternate))
        finally:
            SOCKET.unlink(missing_ok=True)


if __name__ == "__main__":
    if "--check" in sys.argv:
        sys.exit(0 if healthcheck() else 1)
    serve()
