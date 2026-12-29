"""Private TLS model for two scripted prompts; all reads and writes use Rust tools."""

import json
from pathlib import Path
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
scenario = json.loads(Path("scenario").read_text())


class BoardVideo(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt not in scenario["prompts"]:
            return False
        index = scenario["prompts"].index(prompt)
        title = scenario["titles"][index]
        target = json.loads(Path("target").read_text())
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("board-find", "find_tools", {"query": "update_task"}))
            return True

        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "board-find" and [row["name"] for row in result.get("tools", [])] == ["update_task"]:
            print("task rename proposed", flush=True)
            self.reply(request, f"我会修改这张任务卡的标题为「{title}」。", tool_call("board-edit", "invoke_tool", {
                "name": "update_task", "arguments": {"id": target["task"], "title": title},
            }))
        elif (
            call == "board-edit" and index == 0 and result.get("verified") is True
            and result.get("id") == target["task"] and result.get("project_id") == target["project"]
            and result.get("title") == title
        ):
            print("task rename verified", flush=True)
            if common["await_mode"]("finish-rename"):
                self.reply(request, f"看板任务已改名为「{title}」。")
            else:
                self.send_error(504)
        elif call == "board-edit" and index == 1 and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("task rename denied", flush=True)
            self.reply(request, "你现在只有这个项目的查看权限，这次没有修改任务。")
        else:
            print("unexpected checkpoint", call, result.get("code"), result.get("error_code"), flush=True)
            self.send_error(400)
        return True


tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("server.crt", "server.key")
tls.sni_callback = common["check_sni"]
server = ThreadingHTTPServer(("0.0.0.0", 8443), BoardVideo)
server.socket = tls.wrap_socket(server.socket, server_side=True)
print("ready", flush=True)
server.serve_forever()
