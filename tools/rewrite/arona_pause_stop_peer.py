"""Exercise durable cancellation of a proposed write and a paused segment."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]


class PauseStopPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt == "Confirm the new turn after both pauses ended.":
            print("explicit new turn", flush=True)
            self.reply(request, "The new turn completed.")
            return True
        if prompt == "Keep the newer turn running in the second tab.":
            print("new turn awaiting a reply", flush=True)
            if not common["await_mode"]("finish-new-turn"):
                self.send_error(504)
                return True
            self.reply(request, "The newer turn completed.")
            return True

        match = re.fullmatch(r"(Propose a task|Read the project) in project (\d+)\.", prompt)
        if not match:
            return False
        project = int(match[2])
        review = match[1] == "Propose a task"
        stage, tool = ("review", "create_task") if review else ("budget", "get_project")
        discovery = stage + "-discover"
        last = messages[-1]
        if last["role"] == "user":
            print(stage + " discovery", flush=True)
            self.reply(request, "", tool_call(discovery, "find_tools", {"query": tool}))
        elif last.get("tool_call_id") == discovery and tool in {
            entry["name"] for entry in json.loads(last["content"]).get("tools", [])
        }:
            print(stage + (" proposal" if review else " read"), flush=True)
            if not common["await_mode"](stage):
                self.send_error(504)
                return True
            arguments = {"project_id": project, "title": "Task that must stay uncreated"} if review else {"id": project}
            self.reply(request, "", tool_call(stage + "-tool", "invoke_tool", {"name": tool, "arguments": arguments}))
        else:
            print("unexpected model request after " + stage, flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), PauseStopPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
