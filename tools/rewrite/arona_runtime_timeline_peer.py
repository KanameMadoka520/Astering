"""Drive one automatic summary and two bounded local investigations over TLS."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer
from threading import Barrier, BrokenBarrierError

common = runpy.run_path("common")
tool_call = common["tool_call"]
wait = common["await_mode"]
SEED = "Record the launch baseline for the runtime timeline."
SEED_REPLY = "The launch baseline is ready."
SUMMARY = "The synthesized checkpoint retains the launch baseline."
RESULT = "The task was verified. The second investigation failed and needs review."
FAILED_GOAL = "Check an unavailable fixture branch."
READ_FINDING = "The saved launch task was verified without changing it."
children = Barrier(2, action=lambda: print("both child model requests overlapped", flush=True), timeout=12)


class RuntimeTimeline(common["Peer"]):
    def answer(self, request, text, tokens, call=None):
        used, made = tokens
        usage = {"prompt_tokens": used, "completion_tokens": made, "total_tokens": used + made}
        message = {"role": "assistant", "content": text}
        finish = "tool_calls" if call else "stop"
        if call:
            message["tool_calls"] = [dict(call, index=0)] if request.get("stream") else [call]
        if request.get("stream"):
            self.open_stream()
            for frame in (
                {"choices": [{"index": 0, "delta": message}]},
                {"choices": [{"index": 0, "delta": {}, "finish_reason": finish}], "usage": usage},
            ):
                self.wfile.write(b"data: " + json.dumps(frame).encode() + b"\n\n")
            self.wfile.write(b"data: [DONE]\n\n")
        else:
            body = json.dumps({"choices": [{"message": message, "finish_reason": finish}], "usage": usage}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def invalid(self, call):
        print("unexpected timeline checkpoint: " + str(call), flush=True)
        self.send_error(400)

    def branch_request(self, request, messages, prompt):
        if messages[0]["content"].startswith("Summarize earlier turns for continuity"):
            batch = json.loads(prompt)["batch"]
            if not (SEED in batch and SEED_REPLY in batch and "parent-find" in batch and not request.get("tools")):
                self.invalid("automatic summary input")
            elif wait("release-summary", "finish-timeline"):
                print("automatic checkpoint verified the prior turn", flush=True)
                self.answer(request, SUMMARY, (1200, 73))
            else:
                self.send_error(504)
            return True
        if prompt == SEED:
            print("recorded prior timeline turn", flush=True)
            self.answer(request, SEED_REPLY, (230, 15))
            return True
        parent = re.fullmatch(r"Investigate saved fixture card (\d+) with the runtime timeline\.", prompt)
        child = re.fullmatch(r"Read saved fixture card (\d+) without changing it\.", prompt)
        if parent:
            self.parent_request(request, messages, parent[1])
        elif child:
            self.child_request(request, messages[-1], int(child[1]))
        elif prompt == FAILED_GOAL:
            self.failing_child(request, messages[-1])
        else:
            return False
        return True

    def discover(self, request, call, query, tokens):
        self.answer(request, "", tokens, tool_call(call, "find_tools", {"query": query}))

    def invoke(self, request, call, name, arguments, tokens):
        self.answer(request, "", tokens, tool_call(call, "invoke_tool", {"name": name, "arguments": arguments}))

    def parent_request(self, request, messages, card):
        last = messages[-1]
        receipt = json.loads(last["content"]) if last["role"] == "tool" else {}
        tool = last.get("tool_call_id")
        if tool == "parent-delegate":
            reports = receipt.get("children", [])
            if (
                not receipt.get("all_joined") or [row["status"] for row in reports] != ["completed", "failed"]
                or reports[0].get("reply") != READ_FINDING
            ):
                self.invalid("parent receipt")
            elif wait("release-parent", "finish-timeline"):
                print("parent reused completed and failed child receipts", flush=True)
                self.answer(request, RESULT, (950, 41))
            else:
                self.send_error(504)
        elif any(row["content"].endswith(SUMMARY) for row in messages[:-1]):
            if any(row["content"] in {SEED, SEED_REPLY} for row in messages[:-1]):
                self.invalid("checkpoint did not replace upstream context")
                return
            print("parent delegated after applying the checkpoint", flush=True)
            tasks = [
                {"goal": f"Read saved fixture card {card} without changing it."},
                {"goal": FAILED_GOAL},
            ]
            self.answer(request, "", (906, 32), tool_call("parent-delegate", "delegate_tasks", {"tasks": tasks}))
        elif last["role"] == "user":
            print("parent context reached its configured threshold", flush=True)
            self.discover(request, "parent-find", "get_task", (4200, 27))
        else:
            self.invalid(tool)

    def both_arrived(self):
        try:
            children.wait()
            return True
        except BrokenBarrierError:
            self.send_error(504)
            return False

    def child_request(self, request, last, card):
        tools = {row["function"]["name"] for row in request.get("tools", [])}
        if "delegate_tasks" in tools or "update_task" in tools:
            self.invalid("child tool catalogue")
            return
        if last["role"] != "tool":
            if not self.both_arrived():
                return
            if wait("release-read", "finish-timeline"):
                self.discover(request, "child-find-write", "update_task", (400, 17))
            else:
                self.send_error(504)
            return
        call = last.get("tool_call_id")
        receipt = json.loads(last["content"])
        names = [row["name"] for row in receipt.get("tools", [])]
        if call == "child-find-write" and isinstance(receipt.get("tools"), list) and "update_task" not in names:
            self.invoke(request, "child-write", "update_task", {"id": card, "title": "Forbidden title"}, (402, 19))
        elif call == "child-write" and receipt.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("child direct write was refused", flush=True)
            self.discover(request, "child-find-read", "get_task", (404, 21))
        elif call == "child-find-read" and names == ["get_task"]:
            self.invoke(request, "child-read", "get_task", {"id": card}, (406, 23))
        elif call == "child-read" and receipt.get("id") == card and receipt.get("title") == "Saved launch fixture":
            print("child received the real scoped task", flush=True)
            self.answer(request, READ_FINDING, (408, 25))
        else:
            self.invalid(call)

    def failing_child(self, request, last):
        if last["role"] != "tool":
            if self.both_arrived():
                self.discover(request, "failed-find", "list_projects", (312, 13))
        elif last.get("tool_call_id") != "failed-find":
            self.invalid("failing child")
        elif wait("release-failure", "finish-timeline"):
            print("the second child model call failed independently", flush=True)
            self.send_error(503)
        else:
            self.send_error(504)


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), RuntimeTimeline)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
