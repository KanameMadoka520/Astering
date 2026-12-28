"""Prove the app rejects an unavailable image before a project write."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
LOCAL_IMAGE = "https://127.0.0.1/astering-fixture.jpg"
READ = "list_project_background_images"
WRITE = "set_project_background"


class ImagePeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Try the local fixture image for project (\d+): " + re.escape(LOCAL_IMAGE), prompt)
        if not match:
            return False
        last = messages[-1]
        if last["role"] != "tool":
            if "web_search" not in {tool["function"]["name"] for tool in request.get("tools", [])}:
                self.send_error(400)
                return True
            self.reply(request, "", tool_call("web-find-read", "find_tools", {"query": READ}))
            return True

        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        tools = [tool["name"] for tool in result.get("tools", [])]
        if call == "web-find-read" and tools == [READ]:
            self.reply(request, "", tool_call("web-read", "invoke_tool", {"name": READ, "arguments": {}}))
        elif call == "web-read" and result.get("items") == []:
            print("loopback image omitted from safe source list", flush=True)
            self.reply(request, "", tool_call("web-find-write", "find_tools", {"query": WRITE}))
        elif call == "web-find-write" and tools == [WRITE]:
            args = {"project_id": int(match[1]), "source_id": "f" * 64, "request_review": True}
            self.reply(request, "", tool_call("web-write", "invoke_tool", {"name": WRITE, "arguments": args}))
        elif call == "web-write" and result.get("error_code") == "RESOURCE_UNAVAILABLE":
            print("unlisted source rejected before a project or Drive write", flush=True)
            self.reply(request, "The image source was unavailable. The project is unchanged.")
        else:
            print("unexpected web image checkpoint: " + str(call) + " " + str(result.get("error_code", "")), flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ImagePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
