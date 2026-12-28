"""Exercise note deletion, its approval boundary and assistant authorization."""

import json
import re
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]


def denied(answer):
    return answer.get("error_code") in {"TOOL_NOT_FOUND", "TOOL_NOT_LOADED", "TOOL_PERMISSION_DENIED", "TOOL_UNAVAILABLE"}


class NotePeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Note deletion (off|neighbor|clean|draft) (\d+) revision (\d+) outside (\d+)\.", prompt)
        if not match:
            return False
        scenario = match[1]
        target, revision, outside = map(int, match.groups()[1:])
        tool = "delete_note"
        args = {"id": target, "expected_revision": revision}
        visible = scenario != "off"
        sequence = [
            ("delete tool visible" if visible else "delete tool hidden", "find_tools", {"query": tool},
             lambda value: (tool in {item["name"] for item in value["tools"]}) == visible),
        ]
        if visible:
            if scenario == "draft":
                sequence.append(("outside note denied", "invoke_tool", {"name": tool, "arguments": {**args, "id": outside}},
                                 lambda answer: answer.get("error_code") == "RESOURCE_UNAVAILABLE"
                                 and "note" not in answer and "Unshared note marker." not in json.dumps(answer)))
            sequence.append(("verified deletion", "invoke_tool", {"name": tool, "arguments": args},
                             lambda answer: answer.get("verified") is True and answer.get("deleted") is True
                             and answer.get("note_id") == target and answer.get("revision") == revision))
        else:
            sequence.append(("direct deletion denied", "invoke_tool", {"name": tool, "arguments": args}, denied))
        last = messages[-1]
        index = 0
        prefix = "note-delete-" + scenario + "-"
        if last["role"] == "tool":
            returned = re.fullmatch(prefix + r"(\d+)", last.get("tool_call_id", ""))
            if not returned or int(returned[1]) >= len(sequence):
                self.send_error(400)
                return True
            index = int(returned[1])
            label, _, _, verify = sequence[index]
            result = json.loads(last["content"])
            try:
                valid = verify(result)
            except (TypeError, KeyError):
                valid = False
            if not valid:
                print("unexpected checkpoint: " + scenario + " " + label, flush=True)
                self.send_error(400)
                return True
            print(scenario + " " + label, flush=True)
            index += 1
        if index < len(sequence):
            _, name, arguments, _ = sequence[index]
            self.reply(request, "", tool_call(prefix + str(index), name, arguments))
        else:
            self.reply(request, f"The {scenario} deletion check finished.")
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), NotePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
