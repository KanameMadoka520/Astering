"""Verify a saved segment budget against two real delegated model requests."""

import json
import runpy
import ssl
from http.server import ThreadingHTTPServer
from threading import Barrier, BrokenBarrierError

common = runpy.run_path("common")
START = "Compare two synthetic observations in a saved scenario."
GOALS = {
    "Summarize the synthetic amber observation.": "The amber observation is ready.",
    "Summarize the synthetic cobalt observation.": "The cobalt observation is ready.",
}
ANSWER = "Both observations were compared after the segment continued."
children = Barrier(2, action=lambda: print("both segment investigators overlapped", flush=True), timeout=12)


class SegmentProfile(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        names = {tool["function"]["name"] for tool in request.get("tools", [])}
        last = messages[-1]
        if prompt in GOALS:
            if names.intersection({"delegate_tasks", "create_task", "update_task"}) or last["role"] != "user":
                self.send_error(400)
                return True
            try:
                children.wait()
            except BrokenBarrierError:
                self.send_error(504)
            else:
                self.reply(request, GOALS[prompt])
            return True
        if prompt != START:
            return False
        if last["role"] == "user" and "delegate_tasks" in names:
            tasks = [{"goal": goal} for goal in GOALS]
            print("the restored profile enabled delegation", flush=True)
            self.reply(request, "", common["tool_call"]("segment-delegation", "delegate_tasks", {"tasks": tasks}))
        elif last.get("tool_call_id") == "segment-delegation":
            receipt = json.loads(last["content"])
            reports = [(row["goal"], row["status"], row["reply"]) for row in receipt.get("children", [])]
            if reports != [(goal, "completed", reply) for goal, reply in GOALS.items()] or not receipt.get("all_joined"):
                self.send_error(400)
            elif common["await_mode"]("resume-segment"):
                print("the continued segment reused both findings", flush=True)
                self.reply(request, ANSWER)
            else:
                self.send_error(504)
        else:
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), SegmentProfile)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
