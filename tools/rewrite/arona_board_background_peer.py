"""Allow a project write to finish after the browser leaves the full-page chat."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
TITLE = "Renamed from the background"


class BoardBackground(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Rename fixture project (\d+) task (\d+) with the panel closed\.", prompt)
        if not match:
            return False
        project, task = map(int, match.groups())
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("board-background-find", "find_tools", {"query": "update_task"}))
            return True

        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "board-background-find" and [tool["name"] for tool in result.get("tools", [])] == ["update_task"]:
            print("full-page run waits for the board to open", flush=True)
            if common["await_mode"]("apply-board-background", "finish-board-background"):
                args = {"id": task, "title": TITLE}
                self.reply(request, "", tool_call("board-background-write", "invoke_tool", {
                    "name": "update_task", "arguments": args,
                }))
            else:
                self.send_error(504)
        elif (
            call == "board-background-write" and result.get("verified") is True
            and result.get("id") == task and result.get("project_id") == project and result.get("title") == TITLE
        ):
            print("background project task change verified", flush=True)
            if common["await_mode"]("finish-board-background"):
                self.reply(request, "The board task was renamed.")
            else:
                self.send_error(504)
        else:
            print("unexpected board background checkpoint: " + str(call), flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), BoardBackground)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
