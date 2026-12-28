"""Request a real column removal and verify the outcome received by the model."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]


class ColumnDeletePeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        fixture = re.fullmatch(
            r"(Preview|Approve) removing column (\d+) from project (\d+) view (\d+) with destination (\d+)\.",
            prompt,
        )
        if not fixture:
            return False
        scenario = fixture[1]
        bucket, project, view, destination = map(int, fixture.groups()[1:])
        arguments = dict(project_id=project, view_id=view, bucket_id=bucket)
        last = messages[-1]
        call = last.get("tool_call_id") if last["role"] == "tool" else None
        result = json.loads(last["content"]) if call else {}
        prefix = scenario.lower() + "-column-"
        if not call:
            self.reply(request, "", tool_call(prefix + "find", "find_tools", {"query": "delete_bucket"}))
        elif call == prefix + "find" and [t["name"] for t in result.get("tools", [])] == ["delete_bucket"]:
            print(f"{scenario} discovered the real column removal tool", flush=True)
            self.reply(request, "", tool_call(prefix + "write", "invoke_tool", {
                "name": "delete_bucket", "arguments": arguments,
            }))
        elif call == prefix + "write" and scenario == "Preview" and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("verified the owner declined the column removal", flush=True)
            self.reply(request, "The column removal was declined.")
        elif (
            call == prefix + "write" and scenario == "Approve" and result.get("verified") is True
            and result.get("deleted_bucket_id") == bucket and result.get("destination_bucket_id") == destination
            and result.get("tasks_preserved") is True and result.get("tasks_moved") == 3
            and result.get("tasks_deleted") == 0
        ):
            print("verified the refreshed three-task movement receipt", flush=True)
            if common["await_mode"]("release-column-delete"):
                self.reply(request, "The column was removed and all three tasks were moved.")
            else:
                self.send_error(504)
        else:
            print("unexpected column removal checkpoint", flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ColumnDeletePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
