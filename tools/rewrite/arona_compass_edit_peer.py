"""Speak only the fixed Compass editor verification through the isolated model route."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]
SAVED_TITLE = "Approved field survey revision"
SAVED_BODY = "<p>A revision approved through the assistant.</p>"
PRIVATE_MARKER = "Unshared Compass body marker"


def discover(name, visible):
    def check(answer):
        names = [item["name"] for item in answer["tools"]]
        return (name in names) == visible

    return "find_tools", {"query": name}, check


def use(name, args, check):
    return "invoke_tool", {"name": name, "arguments": args}, check


def denied(answer):
    return answer.get("error_code") in {"TOOL_PERMISSION_DENIED", "TOOL_NOT_LOADED", "TOOL_UNAVAILABLE"}


class CompassEditPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Compass editor (read|write) entry (\d+) revision (\d+) outside (\d+)\.", prompt)
        if not match:
            return False
        mode = match[1]
        entry, revision, outside = map(int, match.groups()[1:])
        edit = {"id": entry, "revision": revision, "title": SAVED_TITLE, "content": SAVED_BODY}
        update = "update_compass_entry"
        get = "get_compass_entry"
        if mode == "read":
            steps = [
                ("read tool discovered", *discover(get, True)),
                ("read original revision", *use(get, {"id": entry},
                                                lambda r: r["id"] == entry and r["revision"] == revision)),
                ("private entry denied", *use(get, {"id": outside}, denied)),
                ("write tool hidden", *discover(update, False)),
                ("read profile denied update", *use(update, edit, denied)),
            ]
        else:
            steps = [
                ("write tool discovered", *discover(update, True)),
                ("private update denied", *use(update, {**edit, "id": outside}, denied)),
                ("verified revision", *use(update, edit, lambda r: r["verified"] is True and r["id"] == entry
                                           and r["revision"] == revision + 1 and r["title"] == SAVED_TITLE)),
            ]
        last = messages[-1]
        index = 0
        if last["role"] == "tool":
            step = re.fullmatch("compass-editor-" + mode + r"-(\d+)", last["tool_call_id"])
            if not step or int(step[1]) >= len(steps):
                self.send_error(400)
                return True
            index = int(step[1])
            label, _, _, check = steps[index]
            result = json.loads(last["content"])
            try:
                passed = PRIVATE_MARKER not in last["content"] and check(result)
            except (KeyError, TypeError):
                passed = False
            if not passed:
                code = result.get("error_code")
                if isinstance(code, str) and re.fullmatch(r"[A-Z_]{1,60}", code):
                    print("unexpected checkpoint: " + label + " (" + code + ")", flush=True)
                else:
                    print("unexpected checkpoint: " + label, flush=True)
                self.send_error(400)
                return True
            print(label, flush=True)
            index += 1
        if index < len(steps):
            _, name, args, _ = steps[index]
            self.reply(request, "", tool_call(f"compass-editor-{mode}-{index}", name, args))
        elif mode == "read":
            self.reply(request, "The read-only Compass check finished.")
        elif common["await_mode"](f"release-revised-compass-{entry}"):
            self.reply(request, "The approved Compass revision was saved.")
        else:
            self.send_error(408)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), CompassEditPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
