"""Astering short commands. One bounded, private Unix socket, no request logs."""
import json
import os
import signal
import socket
import struct
import sys
from pathlib import Path

SOCKET = Path("/run/astering-navigation/recognize.sock")
MODELS = Path("/models")
RATE = 16000
MAX_AUDIO = RATE * 2 * 15


def read_exact(connection, size):
    data = bytearray()
    while len(data) < size:
        chunk = connection.recv(size - len(data))
        if not chunk:
            raise ConnectionError
        data.extend(chunk)
    return data


def handle(connection, recognizer, index):
    operation, size = struct.unpack("!cI", read_exact(connection, 5))
    if operation == b"S" and RATE // 5 <= size <= MAX_AUDIO and size % 2 == 0:
        import numpy as np

        pcm = read_exact(connection, size)
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        stream = recognizer.create_stream()
        stream.accept_waveform(RATE, samples)
        recognizer.decode_stream(stream)
        out = stream.result.text.strip().encode("utf-8")
    elif operation == b"I" and 0 < size <= 960:
        text = read_exact(connection, size).decode("utf-8")
        if len(text) > 240:
            return
        out = json.dumps(index.match(text), allow_nan=False).encode("ascii")
    elif operation == b"H" and not size:
        out = b"ready"
    else:
        return
    if len(out) <= 1024:
        connection.sendall(struct.pack("!I", len(out)) + out)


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
        tokens=str(MODELS / "tokens.txt"),
        num_threads=2,
        debug=False,
    )
    index = SemanticIndex(MODELS)
    if SOCKET.is_socket():
        SOCKET.unlink()
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(str(SOCKET))
        listener.listen(6)
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        try:
            while True:
                connection, _ = listener.accept()
                with connection:
                    connection.settimeout(3)
                    try:
                        handle(connection, recognizer, index)
                    except (OSError, ValueError, RuntimeError):
                        # On invalid input, timeouts and abandoned requests, drop
                        # just this client. Never print its buffer or transcript.
                        pass
        finally:
            SOCKET.unlink(missing_ok=True)


if __name__ == "__main__":
    if "--check" in sys.argv:
        sys.exit(0 if healthcheck() else 1)
    serve()
