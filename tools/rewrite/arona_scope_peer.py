"""Model traffic for the composed Arona tool scope browser journey."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

shared = runpy.run_path("common")
call = shared["tool_call"]
MIXED_ARTICLE = "An unchanged synthetic route survey."
MIXED_ENTRY = "Compass memo from the mixed scope"


def discover(label, name, visible=True):
    return (
        label,
        "find_tools",
        {"query": name},
        lambda answer: isinstance(answer.get("tools"), list)
        and (name in [tool["name"] for tool in answer["tools"]]) == visible
        and (not visible or answer.get("transport") == "invoke_tool_v1"),
    )


def invoke(label, name, arguments, predicate):
    return (label, "invoke_tool", {"name": name, "arguments": arguments}, predicate)


def denied(answer):
    return answer.get("error_code") in {
        "TOOL_NOT_FOUND", "TOOL_NOT_LOADED", "TOOL_PERMISSION_DENIED", "TOOL_UNAVAILABLE",
    }


class ScopePeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Scope (mixed|reviewed|unattended|blocked|read|reload|retained|drift) note (\d+) revision (\d+) space (\d+) project (\d+)\.", prompt)
        if not match:
            return False
        scenario = match[1]
        note, revision, space, project = map(int, match.groups()[1:])
        title = f"Task from {scenario} scope"
        create = {"project_id": project, "title": title}
        guarded = scenario in ("reload", "retained", "drift")
        if guarded:
            sequence = [
                discover(f"{scenario} project tool hidden", "list_tasks", False),
                discover(f"{scenario} Compass tool hidden", "list_compass_spaces", False),
                discover(f"{scenario} journal tool hidden", "get_note", False),
            ]
        elif scenario == "mixed":
            sequence = [
                discover("mixed note read discovered", "get_note"),
                invoke("mixed note read checked", "get_note", {"id": note, "max_chars": 80},
                       lambda r: r.get("note_id") == note and r["content_page"]["text"] == MIXED_ARTICLE),
                discover("mixed note write hidden", "update_note", False),
                invoke("mixed note write refused", "update_note",
                       {"id": note, "expected_revision": revision, "content": "A forbidden replacement."}, denied),
                discover("mixed project write hidden", "create_task", False),
                invoke("mixed project write refused", "create_task", create, denied),
                discover("mixed compass write discovered", "create_compass_entry"),
                invoke("mixed compass receipt verified", "create_compass_entry",
                       {"space_id": space, "title": MIXED_ENTRY, "kind": "note", "content": "<p>Synthetic compass content.</p>"},
                       lambda r: r.get("verified") is True and r.get("space_id") == space and r.get("title") == MIXED_ENTRY),
            ]
        elif scenario == "read":
            sequence = [
                discover("read task query discovered", "list_tasks"),
                discover("read task write hidden", "create_task", False),
                invoke("read task write refused", "create_task", create, denied),
            ]
        else:
            result = {
                "reviewed": ("reviewed task rejected", lambda r: r.get("error_code") == "TOOL_PERMISSION_DENIED"),
                "unattended": ("unattended task receipt verified",
                               lambda r: r.get("verified") is True and r.get("project_id") == project),
                "blocked": ("unattended out-of-scope project refused", lambda r: r.get("error_code") == "TOOL_PERMISSION_DENIED"),
            }[scenario]
            sequence = [
                discover(scenario + " task write discovered", "create_task"),
                invoke(result[0], "create_task", create, result[1]),
            ]
        offered = {tool["function"]["name"] for tool in request.get("tools", [])}
        if not {"find_tools", "invoke_tool"} <= offered or (guarded and not offered <= {
            "ask_user", "read_tool_result", "list_chat_attachments", "view_attachment", "find_tools", "invoke_tool",
        }):
            self.send_error(400)
            return True

        prefix = "scope-" + scenario + "-"
        latest = messages[-1]
        next_step = 0
        if latest["role"] == "tool":
            response = re.fullmatch(re.escape(prefix) + r"(\d+)", latest.get("tool_call_id", ""))
            if not response or int(response[1]) >= len(sequence):
                self.send_error(400)
                return True
            index = int(response[1])
            label, _, _, validate = sequence[index]
            value = json.loads(latest["content"])
            try:
                accepted = validate(value)
            except (KeyError, TypeError):
                accepted = False
            if not accepted:
                code = value.get("error_code")
                print("unexpected checkpoint: " + label +
                      (f" ({code})" if isinstance(code, str) and re.fullmatch(r"[A-Z_]{1,60}", code) else ""),
                      flush=True)
                self.send_error(400)
                return True
            print(label, flush=True)
            next_step = index + 1
        if next_step == len(sequence):
            self.reply(request, f"The {scenario} scope check finished.")
        else:
            _, name, args, _ = sequence[next_step]
            self.reply(request, "", call(prefix + str(next_step), name, args))
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ScopePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
