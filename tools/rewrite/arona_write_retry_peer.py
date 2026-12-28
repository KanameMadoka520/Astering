"""Fail a model round after a real approved task write, then verify saved context."""

from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import re
import runpy
import ssl

common = runpy.run_path("common")
TASK = "Survey card saved before the model returned"


class WriteRetryPeer(common["Peer"]):
    verified_task = None

    def branch_request(self, request, messages, prompt):
        scope = re.fullmatch(r"Create one survey card in fixture project (\d+) lane (\d+)\.", prompt)
        if not scope:
            return False
        state = Path("mode").read_text()
        last = messages[-1]
        if last["role"] != "tool" and state == "hold-write-failure":
            print("discovered real task creation", flush=True)
            self.reply(request, "", common["tool_call"]("find-card", "find_tools", {"query": "create_task"}))
            return True
        if last["role"] != "tool":
            self.send_error(400)
            return True
        result = json.loads(last["content"])
        if last["tool_call_id"] == "find-card" and state == "hold-write-failure":
            assert [tool["name"] for tool in result["tools"]] == ["create_task"]
            args = dict(title=TASK, project_id=int(scope[1]), bucket_id=int(scope[2]))
            print("proposed a reviewable task creation", flush=True)
            self.reply(request, "", common["tool_call"](
                "create-card", "invoke_tool", {"name": "create_task", "arguments": args},
            ))
            return True
        saved_receipt = last["tool_call_id"] == "create-card" and result.get("verified") is True
        stored_task = isinstance(result.get("id"), int)
        receipt_count = sum(row.get("tool_call_id") == "create-card" for row in messages)
        prompt_count = sum(row.get("role") == "user" and row.get("content") == prompt for row in messages)
        if not (saved_receipt and stored_task and receipt_count == 1 and prompt_count == 1):
            print("unexpected fixture receipt metadata", saved_receipt, stored_task, receipt_count, prompt_count, flush=True)
            self.send_error(400)
            return True
        if state == "hold-write-failure":
            type(self).verified_task = result["id"]
            print("received a single verified task creation before the failure", flush=True)
            if common["await_mode"]("fail-after-write", "stop"):
                self.send_error(503)
            else:
                self.send_error(504)
            return True
        if state == "resume-after-write" and result["id"] == self.verified_task:
            print("resumed with the same verified task receipt", flush=True)
            self.open_stream()
            self.delta("Continuing from the approved task.\n\n")
            if common["await_mode"]("finish-after-write", "stop"):
                self.delta("The existing survey card was verified without a second creation.")
                self.end_stream(42)
            return True
        self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), WriteRetryPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
