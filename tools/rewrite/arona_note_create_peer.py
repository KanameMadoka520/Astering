"""Exercise the first private note in an otherwise empty synthetic library."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
CONTENT = "# Field log\n\nThe red trail is open.\n"


class NotePeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Create the (disabled|declined|accepted) fixture note\.", prompt)
        if not match:
            return False
        scenario = match[1]
        title = "First field log" if scenario == "accepted" else "Unapproved field log"

        def verify_write(result):
            if scenario == "declined":
                return result.get("error_code") == "TOOL_PERMISSION_DENIED"
            return (result.get("verified") is True and result.get("note_id", 0) > 0
                    and result["note"]["id"] == result["note_id"] and result["note"]["title"] == title
                    and result["note"]["revision"] > 0 and "content" not in result["note"])

        steps = [
            ("library discovered", "find_tools", {"query": "list_notes"},
             lambda result: "list_notes" in {item["name"] for item in result["tools"]}),
            ("library empty", "invoke_tool", {"name": "list_notes", "arguments": {}},
             lambda result: result.get("items") == []),
            ("creation discovered", "find_tools", {"query": "create_note"},
             lambda result: "create_note" in {item["name"] for item in result["tools"]}),
            ("review refused" if scenario == "declined" else "creation verified", "invoke_tool",
             {"name": "create_note", "arguments": {"title": title, "content": CONTENT, "pinned": False}}, verify_write),
        ]
        if scenario == "disabled":
            denied = {"TOOL_NOT_FOUND", "TOOL_NOT_LOADED", "TOOL_PERMISSION_DENIED", "TOOL_UNAVAILABLE"}
            steps = [
                ("notes absent from discovery", "find_tools", {"query": "list_notes,create_note"},
                 lambda result: isinstance(result["tools"], list)
                 and not {"list_notes", "create_note"}.intersection(item["name"] for item in result["tools"])),
                ("direct listing refused", "invoke_tool", {"name": "list_notes", "arguments": {}},
                 lambda result: result.get("error_code") in denied),
                ("direct creation refused", "invoke_tool",
                 {"name": "create_note", "arguments": {"title": title, "content": CONTENT, "pinned": False}},
                 lambda result: result.get("error_code") in denied),
            ]
        last = messages[-1]
        prefix = "note-create-" + scenario + "-"
        index = 0
        if last["role"] == "tool":
            completed = re.fullmatch(prefix + r"(\d+)", last.get("tool_call_id", ""))
            if not completed or int(completed[1]) >= len(steps):
                self.send_error(400)
                return True
            index = int(completed[1])
            label, _, _, verify = steps[index]
            value = json.loads(last["content"])
            try:
                passed = "Other account anchor" not in last["content"] and verify(value)
            except (TypeError, KeyError):
                passed = False
            if not passed:
                print("unexpected checkpoint: " + scenario + " " + label, flush=True)
                self.send_error(400)
                return True
            print(scenario + " " + label, flush=True)
            index += 1
        if index < len(steps):
            _, tool, args, _ = steps[index]
            self.reply(request, "", tool_call(prefix + str(index), tool, args))
        elif scenario != "accepted" or common["await_mode"]("release-note-create"):
            self.reply(request, f"The {scenario} note check finished.")
        else:
            self.send_error(408)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), NotePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
