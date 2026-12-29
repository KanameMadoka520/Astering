"""Pinned private model for the Arona browser WAV and cleanup journey."""

from email import policy
from email.parser import BytesParser
from http.server import ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import runpy
import ssl
import wave

common = runpy.run_path("common")
RAW = "Recorded raw phrase."
CLEANED = "Edited recording transcript."
SENT = "Keep the raw result. Recorded raw phrase. I added this by hand."
RECORDED_EDITED = "Recorded raw phrase. Keep my additional instruction."
RECORDINGS = {
    "record-recovery": "after device recovery",
    "record-send": "before explicit send",
    "record-gesture": "for the accepted microphone gesture",
}


class VoiceFilePeer(common["Peer"]):
    def do_POST(self):
        if self.path != "/v1/audio/transcriptions":
            return super().do_POST()
        if not (
            self.connection.approved and self.headers.get("Host") == common["DOMAIN"] + ":8443"
            and self.headers.get("Authorization") == "Bearer " + common["TOKEN"]
        ):
            self.send_error(403)
            return
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size < 224 * 1024 or self.headers.get_content_type() != "multipart/form-data":
            self.send_error(400)
            return
        header = f"Content-Type: {self.headers['Content-Type']}\r\n\r\n".encode("ascii")
        body = BytesParser(policy=policy.default).parsebytes(header + self.rfile.read(size))
        fields = {part.get_param("name", header="Content-Disposition"): part for part in body.iter_parts()}
        assert fields["model"].get_content() == "arona-audio-lab"
        attachment = fields["file"]
        state = Path("mode").read_text()
        recorded = RECORDINGS.get(state)
        assert attachment.get_filename() == ("command.wav" if recorded else "recording.wav")
        with wave.open(BytesIO(attachment.get_payload(decode=True))) as audio:
            assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (1, 2, 16000)
            frames = audio.getnframes()
            if recorded:
                assert 2560 <= frames <= 32000
                samples = audio.readframes(frames)
                assert any(abs(sample) > 1600 for sample in memoryview(samples).cast("h"))
            else:
                assert frames == 6400
        if recorded:
            print(f"recorded PCM reached the recognizer {recorded}", flush=True)
        else:
            number = {
                "no-cleanup": "first", "hold-cleanup": "second",
                "hold-edited": "third", "fail-cleanup": "fourth", "hold-switch": "fifth",
            }
            print(f"{number[state]} WAV reached the recognizer", flush=True)
        payload = json.dumps({"text": RAW}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def branch_request(self, request, messages, prompt):
        state = Path("mode").read_text()
        if prompt == SENT and state == "fail-cleanup" and request.get("stream") is True:
            print("edited raw transcript sent explicitly once", flush=True)
            self.reply(request, "I received the edited transcript.")
            return True
        if prompt == RECORDED_EDITED and state == "record-send" and request.get("stream") is True:
            print("received the explicit original transcript once", flush=True)
            self.reply(request, "The original instructions were delivered.")
            return True
        recorded = state.removeprefix("release-")
        hold = {
            ("record-edit", "Before cleanup."): ("for edited draft", "for edited draft"),
            ("record-send", RAW): ("before explicit send", "after explicit send"),
        }.get((recorded, prompt))
        if request.get("tools"):
            return False
        if hold:
            waiting, released = hold
            print(f"held real cleanup {waiting}", flush=True)
            if common["await_mode"]("release-" + recorded):
                print(f"released real cleanup {released}", flush=True)
                self.reply(request, CLEANED)
            else:
                self.send_error(504)
            return True
        if prompt != RAW:
            return False
        if state == "fail-cleanup":
            print("cleanup peer returned a synthetic failure", flush=True)
            self.send_error(422)
            return True
        state = state.removeprefix("release-")
        checkpoints = {
            "hold-cleanup": "unchanged transcript held by the cleanup peer",
            "hold-edited": "edited transcript held by the cleanup peer",
            "hold-switch": "first conversation cleanup released after switching",
        }
        if state not in checkpoints:
            return False
        if state != "hold-switch":
            print(checkpoints[state], flush=True)
        if common["await_mode"]("release-" + state, "stop"):
            if state == "hold-switch":
                print(checkpoints[state], flush=True)
            self.reply(request, CLEANED)
        else:
            self.send_error(504)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), VoiceFilePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
