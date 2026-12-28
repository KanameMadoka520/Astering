"""Private fixture peer for the actual four-attachment model request."""

from base64 import b64decode
from hashlib import sha256
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import runpy
import ssl

shared = runpy.run_path("common")


class FilesPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        preview = prompt.startswith("Review the single fixture history image.")
        if not preview and not prompt.startswith("Review the attached fixture package."):
            return False
        content = next(message["content"] for message in reversed(messages) if message["role"] == "user")
        expected = json.loads(Path("mode").read_text())["images"]
        images = [part["image_url"]["url"].partition(",") for part in content if part["type"] == "image_url"]
        actual = [sha256(b64decode(raw, validate=True)).hexdigest() for mime, _, raw in images
                  if mime in ("data:image/webp;base64", "data:image/png;base64")]
        if preview and len(actual) == 1 and actual == expected:
            print("one owner-authorized history image reached the model", flush=True)
            self.reply(request, "The attached history image was received.")
            return True
        if preview or sorted(actual) != sorted(expected) or "proof-0.txt" not in prompt or "proof 0" not in prompt:
            print("incomplete fixture package at the model", flush=True)
            self.send_error(400)
            return True
        print("three original images and text attachment reached the model", flush=True)
        self.reply(request, "The fixture package reached the model intact.")
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), FilesPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
