"""Private chat model for the cross-account speech and tool journey."""

from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import runpy
import ssl

shared = runpy.run_path("common")
tool_call = shared["tool_call"]

OPEN = "Read the north archive report."
A_PUBLIC = "The north archive report is ready."
UPDATE = "Rename the north archive task after presenting the plan."
A_FINAL = "The north archive write has been verified."
B_REPLY = "The south station report is ready."


class AccountVoicePeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        fixture = json.loads(Path("fixture").read_text())
        tools = {item["function"]["name"] for item in request.get("tools", [])}
        if fixture["role"] == "second":
            payload = json.dumps(messages, ensure_ascii=False).lower()
            correct_prompt = prompt == "South station draft. South audible passage."
            isolated = not any(word in payload for word in ("north archive", "north audible", "north unsent"))
            if not (correct_prompt and isolated and "update_task" not in tools):
                print("unexpected second account input shape",
                      "expected prompt:", correct_prompt, "isolated:", isolated,
                      "write definition:", "update_task" in tools)
                self.send_error(400)
                return True
            last = messages[-1]
            if last["role"] != "tool" and "find_tools" in tools:
                self.reply(request, "", tool_call("south-find", "find_tools", {"query": "update_task"}))
                return True
            if last["role"] == "tool":
                result = json.loads(last["content"])
                if last.get("tool_call_id") != "south-find" or result.get("tools"):
                    print("unexpected second account write discovery")
                    self.send_error(400)
                    return True
            print("second account model saw only its own dictation and no write access")
            self.reply(request, B_REPLY)
            return True

        if prompt == OPEN and request.get("stream"):
            self.open_stream()
            self.delta(A_PUBLIC)
            print("first account reply waiting")
            if shared["await_mode"]("initial-reply", "finish"):
                self.end_stream(18)
                print("first account reply complete")
            return True

        if prompt != UPDATE:
            return False
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("account-find", "find_tools", {"query": "update_task"}))
            return True
        action = last.get("tool_call_id")
        result = json.loads(last["content"])
        if action == "account-find" and [row["name"] for row in result.get("tools", [])] == ["update_task"]:
            print("first account write awaiting review")
            self.reply(request, "", tool_call("account-change", "invoke_tool", {
                "name": "update_task", "arguments": {"id": fixture["task"], "title": fixture["title"]},
            }))
        elif (
            action == "account-change" and result.get("verified") is True
            and result.get("id") == fixture["task"] and result.get("project_id") == fixture["project"]
            and result.get("title") == fixture["title"] and request.get("stream")
        ):
            self.open_stream()
            self.delta("Verifying the north archive tool result.")
            print("first account write verified before switching")
            if shared["await_mode"]("finish"):
                self.delta(" " + A_FINAL)
                self.end_stream(18)
                print("first account final released after switching")
        else:
            print("unexpected first account tool response shape")
            self.send_error(400)
        return True


tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("server.crt", "server.key")
tls.sni_callback = shared["check_sni"]
server = ThreadingHTTPServer(("0.0.0.0", 8443), AccountVoicePeer)
server.socket = tls.wrap_socket(server.socket, server_side=True)
print("ready")
server.serve_forever()
