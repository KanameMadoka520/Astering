"""OpenAI-compatible peer for synthetic Arona workflows inside the isolated network."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import ssl
import time

TOKEN = Path("token").read_text()
DOMAIN = "models.example.invalid"
PUBLIC_NOTE = "Field log verified by the assistant."
RESULT = "The field log was updated while you were away."


def tool_call(call_id, name, arguments):
    return {
        "id": call_id, "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)},
    }


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, request, answer, tool=None):
        message = {"role": "assistant", "content": answer}
        finish = "tool_calls" if tool else "stop"
        if request.get("stream"):
            if tool:
                message["tool_calls"] = [dict(tool, index=0)]
            frames = [
                {"choices": [{"index": 0, "delta": message}]},
                {
                    "choices": [{"index": 0, "delta": {}, "finish_reason": finish}],
                    "usage": {"prompt_tokens": 240, "completion_tokens": 22, "total_tokens": 262},
                },
            ]
            payload = b"".join(b"data: " + json.dumps(frame).encode() + b"\n\n" for frame in frames)
            payload += b"data: [DONE]\n\n"
        else:
            if tool:
                message["tool_calls"] = [tool]
            payload = json.dumps({"choices": [{"message": message, "finish_reason": finish}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if request.get("stream") else "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        if not (
            self.connection.approved and self.headers.get("Host") == DOMAIN + ":8443"
            and self.headers.get("Authorization") == "Bearer " + TOKEN
            and self.path == "/v1/chat/completions"
        ):
            self.send_error(403)
            return
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size < 128 * 1024:
            self.send_error(400)
            return
        request = json.loads(self.rfile.read(size))
        if request.get("model") != "arona-lab":
            print("wrong fixture model", flush=True)
            self.send_error(400)
            return
        messages = request["messages"]
        prompt = next((msg["content"] for msg in reversed(messages) if msg["role"] == "user"), "")
        match = re.search(r"Update fixture note (\d+) from revision (\d+)\.", prompt)
        if not match:
            print("fixture prompt missing", flush=True)
            self.send_error(400)
            return
        article, revision = map(int, match.groups())
        last = messages[-1]
        if last["role"] != "tool":
            names = {tool["function"]["name"] for tool in request.get("tools", [])}
            if "find_tools" not in names or "create_task" in names:
                self.send_error(400)
                return
            print("note discovery", flush=True)
            self.reply(request, "", tool_call("find-note", "find_tools", {"query": "update_note"}))
            return
        receipt = json.loads(last["content"])
        if last.get("tool_call_id") == "find-note":
            if not (
                receipt.get("transport") == "invoke_tool_v1"
                and [tool["name"] for tool in receipt["tools"]] == ["update_note"]
            ):
                self.send_error(400)
                return
            print("proposal", flush=True)
            arguments = dict(id=article, expected_revision=revision, content=PUBLIC_NOTE)
            self.reply(request, "I will update the requested field log.",
                       tool_call("edit-note", "invoke_tool", {"name": "update_note", "arguments": arguments}))
            return
        note = receipt.get("note", {})
        if not (
            last.get("tool_call_id") == "edit-note"
            and receipt.get("verified") is True and receipt.get("success") is True
            and receipt.get("note_id") == article and note.get("revision") == revision + 1
            and "content" not in note
        ):
            print("invalid note receipt", flush=True)
            self.send_error(400)
            return
        print("verified note receipt", flush=True)
        for _ in range(350):
            if Path("mode").read_text() == "release":
                self.reply(request, RESULT)
                return
            time.sleep(0.1)
        self.send_error(504)


def check_sni(sock, name, _context):
    sock.approved = name == DOMAIN


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = check_sni
    http = ThreadingHTTPServer(("0.0.0.0", 8443), Peer)
    http.socket = tls.wrap_socket(http.socket, server_side=True)
    print("ready", flush=True)
    http.serve_forever()
