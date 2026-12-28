"""Allow a separate conversation to stream while a summary is held."""

import json
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")


class CompactPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if messages[0]["content"].startswith("Summarize earlier turns for continuity"):
            print("source conversation summary started", flush=True)
        if prompt != "Work while the other conversation summarizes.":
            return super().branch_request(request, messages, prompt)
        history = json.dumps(messages)
        if not request.get("stream") or any(marker in history for marker in (common["FIRST"], common["SECOND"], common["SUMMARY"])):
            self.send_error(400)
            return True
        print("separate conversation still able to generate", flush=True)
        self.open_stream()
        self.delta("Work here continued while the summary was pending.\n\n")
        if common["await_mode"]("finish-parallel-compact"):
            self.delta("Only this conversation completed its reply.")
            self.end_stream(22)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), CompactPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
