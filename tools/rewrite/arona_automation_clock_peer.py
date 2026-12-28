"""Verify the stored schedule scope in a real due Arona run."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
TASK = "Created by the scheduled fixture automation"


class AutomationClock(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Try scheduled fixture writes in project (\d+) and then project (\d+)\.", prompt)
        if not match:
            return False
        excluded, allowed = map(int, match.groups())
        last = messages[-1]
        if last["role"] != "tool":
            print("due agent requested task discovery", flush=True)
            self.reply(request, "", tool_call("clock-find", "find_tools", {"query": "create_task"}))
            return True

        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "clock-find" and [tool["name"] for tool in result.get("tools", [])] == ["create_task"]:
            self.write_task(request, "clock-excluded", excluded)
        elif call == "clock-excluded" and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("due agent refused the removed project", flush=True)
            self.write_task(request, "clock-allowed", allowed)
        elif (
            call == "clock-allowed" and result.get("verified") is True
            and result.get("project_id") == allowed and result.get("title") == TASK
        ):
            print("due agent verified the permitted write", flush=True)
            self.reply(request, "The due run created one task in the saved project scope.")
        else:
            print("unexpected due checkpoint: " + str(call), flush=True)
            self.send_error(400)
        return True

    def write_task(self, request, call, project):
        self.reply(request, "", tool_call(call, "invoke_tool", {
            "name": "create_task", "arguments": {"project_id": project, "title": TASK},
        }))


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), AutomationClock)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
