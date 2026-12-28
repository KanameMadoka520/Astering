"""Request a scoped list reorder and check the real approval outcome."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]


class ListOrderPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        fixture = re.fullmatch(r"(Preview|Approve) moving task (\d+) to the head of project (\d+) list (\d+)\.", prompt)
        if not fixture:
            return False
        scenario, task, project, view = fixture.groups()
        scope = dict(project_id=int(project), view_id=int(view), bucket_id=0)
        task = int(task)
        last = messages[-1]
        call = last.get("tool_call_id") if last["role"] == "tool" else None
        result = json.loads(last["content"]) if call else {}
        prefix = scenario.lower() + "-list-"
        read, write = "list_view_tasks", "reorder_view_tasks"
        if not call:
            self.reply(request, "", tool_call(prefix + "find-read", "find_tools", {"query": read}))
        elif call == prefix + "find-read" and [t["name"] for t in result.get("tools", [])] == [read]:
            self.reply(request, "", tool_call(prefix + "read", "invoke_tool", {"name": read, "arguments": scope}))
        elif call == prefix + "read" and result.get("items") and result.get("total") == 62:
            self.reply(request, "", tool_call(prefix + "find-write", "find_tools", {"query": write}))
        elif call == prefix + "find-write" and [t["name"] for t in result.get("tools", [])] == [write]:
            order = json.loads(next(msg["content"] for msg in messages if msg.get("tool_call_id") == prefix + "read"))
            args = dict(scope, task_ids=[task], after_task_id=0, before_task_id=order["items"][0]["id"],
                        order_version=order["order_version"])
            print(f"{scenario} proposed a real list order", flush=True)
            self.reply(request, "", tool_call(prefix + "write", "invoke_tool", {"name": write, "arguments": args}))
        elif call == prefix + "write" and scenario == "Preview" and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("verified the order proposal was declined", flush=True)
            self.reply(request, "The list order request was declined.")
        elif (
            call == prefix + "write" and scenario == "Approve" and result.get("manual_order_saved") is True
            and result.get("view_kind") == "list" and result.get("verified") is True
            and result.get("task_ids") == [task] and all(result.get(field) == value for field, value in scope.items())
        ):
            print("verified the list order receipt", flush=True)
            self.reply(request, "The list order was saved.")
        else:
            print("unexpected list order checkpoint", flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ListOrderPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
