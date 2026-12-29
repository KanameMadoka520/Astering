"""Private fixture peer for the actual four-attachment model request."""

from base64 import b64decode
from hashlib import sha256
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import runpy
import ssl

shared = runpy.run_path("common")
QUERY = "Public rainfall survey references"
SOURCE = "https://arona-references.invalid/public-survey"


class FilesPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        if "web_search_options" in request:
            if len(messages) != 1 or not prompt.endswith("Query: " + QUERY) or any(
                marker in prompt for marker in ("proof-0.txt", "proof 0", "fixture package", "data:image")
            ):
                self.send_error(400)
                return True
            self.open_stream()
            citation = {"type": "url_citation", "url_citation": {"title": "Public survey reference", "url": SOURCE}}
            frame = {"choices": [{"index": 0, "delta": {
                "role": "assistant", "content": "A synthetic public overview.", "annotations": [citation],
            }}]}
            self.wfile.write(b"data: " + json.dumps(frame).encode() + b"\n\n")
            self.end_stream(22)
            print("verified that the isolated search only received the public query", flush=True)
            return True
        preview = prompt.startswith("Review the single fixture history image.")
        if not preview and not prompt.startswith("Review the attached fixture package."):
            return False
        content = next(message["content"] for message in reversed(messages) if message["role"] == "user")
        package = json.loads(Path("mode").read_text())
        expected = package["images"]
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
        tools = [item["function"]["name"] for item in request.get("tools", [])]
        if package.get("search_mode") == "required":
            last = messages[-1]
            if last["role"] == "user":
                if tools != ["web_search"]:
                    self.send_error(400)
                    return True
                self.reply(request, "", shared["tool_call"]("package-search", "web_search", {"query": QUERY}))
                return True
            receipt = json.loads(last["content"])
            if (last.get("tool_call_id") != "package-search" or receipt.get("verified") is not True
                    or [source.get("url") for source in receipt.get("sources", [])] != [SOURCE]):
                self.send_error(400)
                return True
            print("verified search receipt returned to the attachment turn", flush=True)
        elif package.get("search_mode") == "off":
            if "web_search" in tools:
                self.send_error(400)
                return True
            print("verified web search was absent from the model catalogue", flush=True)
        print("three original images and text attachment reached the model", flush=True)
        reply = "The fixture package reached the model intact."
        if "search_mode" in package:
            reply += "\n\n附件已核对。"
        self.reply(request, reply)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), FilesPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
