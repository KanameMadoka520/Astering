"""Propose a real project grant, then check the revised approval receipt."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]


class GrantPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        fixture = re.fullmatch(r"Review the (accepted|declined|revoked) grant for project (\d+) to (\d+) @([\w-]+)\.", prompt)
        if not fixture:
            return False
        scenario, project, user, username = fixture.groups()
        fields = {"project_id": int(project), "user_id": int(user), "username": username, "permission": "read"}
        last = messages[-1]
        call = last.get("tool_call_id")
        receipt = json.loads(last["content"]) if last["role"] == "tool" else {}
        if not call:
            self.reply(request, "", tool_call("grant-discover", "find_tools", {"query": "share_project"}))
        elif call == "grant-discover" and [t["name"] for t in receipt.get("tools", [])] == ["share_project"]:
            proposal = tool_call("grant-propose", "invoke_tool", {
                "name": "share_project", "arguments": {**fields, "request_review": True},
            })
            if scenario == "revoked":
                print("holding a grant before invoking its discovered contract", flush=True)
                self.open_stream()
                self.delta("The model found the project sharing contract.\n\n")
                if common["await_mode"]("release-revoked-grant"):
                    for frame in (
                        {"choices": [{"index": 0, "delta": {"tool_calls": [dict(proposal, index=0)]}}]},
                        {"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]},
                    ):
                        self.wfile.write(b"data: " + json.dumps(frame).encode() + b"\n\n")
                    self.wfile.write(b"data: [DONE]\n\n")
            else:
                print("discovered the genuine project grant tool", flush=True)
                self.reply(request, "", proposal)
        elif (
            call == "grant-propose" and scenario == "revoked"
            and receipt.get("error_code") in {"TOOL_PERMISSION_DENIED", "RESOURCE_UNAVAILABLE"}
        ):
            print("grant blocked after project access was revoked", flush=True)
            self.reply(request, "The project grant was blocked after access changed.")
        elif call == "grant-propose" and scenario == "declined" and receipt.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("revised project grant declined", flush=True)
            self.reply(request, "The revised project grant was declined.")
        elif (
            call == "grant-propose" and scenario == "accepted" and receipt.get("verified") is True
            and receipt.get("permission") == "write" and receipt.get("effective_permission") == "write"
            and receipt.get("project_id") == fields["project_id"] and receipt.get("user_id") == fields["user_id"]
            and receipt.get("descendant_count") == 2
        ):
            print("revised project grant verified", flush=True)
            self.reply(request, "The revised project grant was verified.")
        else:
            print("unexpected project grant checkpoint", flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), GrantPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
