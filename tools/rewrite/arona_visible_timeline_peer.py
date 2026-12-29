"""Four public model rounds with real read results on both application versions."""

from http.server import ThreadingHTTPServer
import json
import re
import runpy
import ssl

common = runpy.run_path("common")
tool = common["tool_call"]
PROJECT = "Visible timeline project"
CARDS = ("Prepare the field brief", "Check the survey markers")
FOREIGN = "Other account's private field marker"
PRIVATE_FIELD = "synthetic-private-provider-field"
PUBLIC = (
    "I will locate the survey project.",
    "I will check both saved cards.",
    "I will verify whether the final reference is available.",
)
FINAL_START = "Both survey cards were checked."
FINAL_END = "The unavailable reference was left out."
CHECKPOINTS = [
    "listed the real scoped project",
    "received two distinct real task results",
    "the other account's task was refused",
    "finished the fourth public round",
]


class VisibleTimeline(common["Peer"]):
    def frame(self, delta, finish=None):
        frame = {"choices": [{"index": 0, "delta": delta}]}
        if finish:
            frame["choices"][0]["finish_reason"] = finish
            frame["usage"] = {"prompt_tokens": 490, "completion_tokens": 26, "total_tokens": 516}
        self.wfile.write(b"data: " + json.dumps(frame).encode() + b"\n\n")

    def round(self, index, calls):
        self.open_stream()
        delta = {"role": "assistant", "content": PUBLIC[index]}
        if index != 1:
            delta["reasoning_content"] = PRIVATE_FIELD
        self.frame(delta)
        self.frame({"tool_calls": [dict(call, index=i) for i, call in enumerate(calls)]}, "tool_calls")
        self.wfile.write(b"data: [DONE]\n\n")

    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Inspect fixture project (\d+) cards (\d+), (\d+) and (\d+)\.", prompt)
        if not match:
            return False
        if not request.get("stream"):
            self.send_error(400)
            return True
        project, first, second, foreign = map(int, match.groups())
        last = messages[-1]
        if last["role"] == "user":
            self.round(0, [tool("timeline-project", "list_projects", {})])
            return True
        if last["role"] != "tool":
            self.send_error(400)
            return True
        call = last.get("tool_call_id")
        if call == "timeline-project":
            rows = json.loads(last["content"])
            rows = rows.get("items", rows.get("projects", [])) if isinstance(rows, dict) else rows
            if not any(row.get("id") == project and row.get("title") == PROJECT for row in rows):
                self.send_error(400)
                return True
            print(CHECKPOINTS[0], flush=True)
            self.round(1, [tool("timeline-first", "get_task", {"id": first}),
                           tool("timeline-second", "get_task", {"id": second})])
        elif call == "timeline-second":
            results = [json.loads(message["content"]) for message in messages[-2:] if message["role"] == "tool"]
            if [(row.get("id"), row.get("title")) for row in results] != list(zip((first, second), CARDS)):
                self.send_error(400)
                return True
            print(CHECKPOINTS[1], flush=True)
            self.round(2, [tool("timeline-foreign", "get_task", {"id": foreign})])
        elif call == "timeline-foreign":
            denied = json.loads(last["content"])
            if FOREIGN in last["content"] or not (denied.get("error") or denied.get("error_code") or denied.get("message")):
                self.send_error(400)
                return True
            print(CHECKPOINTS[2], flush=True)
            self.open_stream()
            self.frame({"role": "assistant", "content": FINAL_START})
            if common["await_mode"]("finish-visible-timeline"):
                self.frame({"content": " " + FINAL_END}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")
                print(CHECKPOINTS[3], flush=True)
        else:
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), VisibleTimeline)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
