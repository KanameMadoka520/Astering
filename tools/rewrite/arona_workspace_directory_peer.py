"""Synthetic model for real project review and directory invalidation."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
NAMES = {
    "catalogue": "First approved directory title",
    "notes": "Second approved directory title",
    "declined": "Unapproved directory title",
}


class DirectoryPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Rename fixture directory project (\d+) from (catalogue|notes|declined)\.", prompt)
        if not match:
            return False
        project, view = int(match[1]), match[2]
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("directory-discover", "find_tools", {"query": "update_project"}))
            return True
        action, result = last.get("tool_call_id"), json.loads(last["content"])
        if action == "directory-discover" and [t["name"] for t in result.get("tools", [])] == ["update_project"]:
            print(f"{view} project discovery", flush=True)
            if common["await_mode"]("apply-directory-" + view, "finish-directory-" + view):
                self.reply(request, "", tool_call("directory-write", "invoke_tool", {
                    "name": "update_project", "arguments": {"id": project, "title": NAMES[view]},
                }))
            else:
                self.send_error(504)
        elif action == "directory-write" and view == "declined" and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("declined project refused", flush=True)
            self.reply(request, "The project rename was declined.")
        elif (action == "directory-write" and view != "declined" and result.get("id") == project
              and result.get("title") == NAMES[view] and result.get("verified") is True):
            print(f"{view} project verified", flush=True)
            if common["await_mode"]("finish-directory-" + view):
                self.reply(request, "The project directory was updated.")
            else:
                self.send_error(504)
        else:
            print("unexpected project directory checkpoint", flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), DirectoryPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
