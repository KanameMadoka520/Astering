"""Keep independent conversations active while a scoped background task changes."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
await_mode = common["await_mode"]
UPDATED = "Finished North survey task"
UNSENT = "Independent unsent check."


class ParallelPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if UNSENT in json.dumps(messages):
            print("unexpected unsent input", flush=True)
            self.send_error(400)
            return True
        if prompt == "Read in the separate southern conversation.":
            if not request.get("stream") or "Scoped North update" in json.dumps(messages):
                self.send_error(400)
                return True
            print("independent conversation streaming", flush=True)
            self.open_stream()
            self.delta("The independent conversation is still working.\n\n")
            if await_mode("finish-parallel"):
                self.delta("The southern conversation is complete.")
                self.end_stream(22)
            return True

        match = re.fullmatch(r"Scoped North update project (\d+) task (\d+) outside (\d+)\.", prompt)
        if not match:
            return False
        project, target, outside = map(int, match.groups())
        if "separate southern conversation" in json.dumps(messages):
            self.send_error(400)
            return True
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("parallel-discover", "find_tools", {"query": "update_task"}))
            return True

        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "parallel-discover" and [t["name"] for t in result.get("tools", [])] == ["update_task"]:
            print("waiting to write in the first conversation", flush=True)
            if await_mode("release-parallel-write", "finish-parallel"):
                self.reply(request, "", tool_call("parallel-denied", "invoke_tool", {
                    "name": "update_task", "arguments": {"id": outside, "title": "Out of scope", "done": True},
                }))
            else:
                self.send_error(504)
        elif call == "parallel-denied" and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("separate project write refused", flush=True)
            self.reply(request, "", tool_call("parallel-write", "invoke_tool", {
                "name": "update_task", "arguments": {"id": target, "title": UPDATED, "done": True},
            }))
        elif (call == "parallel-write" and result.get("verified") is True and result.get("id") == target
              and result.get("project_id") == project and result.get("title") == UPDATED and result.get("done") is True):
            print("only the first project received a verified task write", flush=True)
            if await_mode("finish-parallel"):
                self.reply(request, "The northern task update is complete.")
            else:
                self.send_error(504)
        else:
            print("unexpected parallel checkpoint: " + str(call), flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ParallelPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
