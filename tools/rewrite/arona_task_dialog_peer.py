"""Exercise the addressable scope of the open task without IDs in the request text."""

import json
from http.server import ThreadingHTTPServer
import runpy
import ssl

common = runpy.run_path("common")
tool_call = common["tool_call"]
TITLE = "Updated in the open task"
RENAME = "Rename the current task."
PROBE = "Is a task currently selected?"


def current_page(messages):
    for message in reversed(messages):
        if message["role"] != "user" or not isinstance(message["content"], str):
            continue
        try:
            context = json.loads(message["content"])
        except ValueError:
            continue
        if isinstance(context, dict) and set(context) == {"execution_context", "page_data"}:
            page = json.loads(context["page_data"])
            assert page["page"] == "project"
            assert page["project_id"] == context["execution_context"]["project_id"]
            assert page["project_id"] in context["execution_context"]["write_project_ids"]
            return page
    raise AssertionError("missing current page context")


class TaskDialog(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt not in (RENAME, PROBE):
            return False
        page = current_page(messages)
        if prompt == PROBE:
            assert set(page) == {"page", "project_id", "view_id"}
            assert messages[-1]["role"] == "user"
            print("verified that the reopened panel sent no stale task id", flush=True)
            self.reply(request, "No task is currently selected.")
            return True

        assert set(page) == {"page", "project_id", "view_id", "task_id"}
        task = page["task_id"]
        last = messages[-1]
        if last["role"] != "tool":
            print("received the open task id only through scoped page context", flush=True)
            self.reply(request, "", tool_call("task-dialog-discover", "find_tools", {"query": "update_task"}))
            return True
        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "task-dialog-discover" and [t["name"] for t in result.get("tools", [])] == ["update_task"]:
            self.reply(request, "", tool_call("task-dialog-write", "invoke_tool", {
                "name": "update_task", "arguments": {"id": task, "title": TITLE},
            }))
        elif (call == "task-dialog-write" and result.get("verified") is True
              and result.get("id") == task and result.get("project_id") == page["project_id"]
              and result.get("title") == TITLE):
            print("verified the approved rename of the open task", flush=True)
            self.reply(request, "The open task was renamed.")
        else:
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), TaskDialog)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
