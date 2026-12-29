"""Fixture for an ordinary send and a held manual summary of synthetic turns."""

import json
from pathlib import Path
import runpy
import ssl
from http.server import ThreadingHTTPServer


common = runpy.run_path("common")


class HistoryPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt == "First visit draft.":
            print("ordinary reply", flush=True)
            self.reply(request, "The first chat reply is ready.")
            return True
        if not messages[0]["content"].startswith("Summarize earlier turns for continuity"):
            return False
        payload = json.loads(prompt)
        if request.get("tools") or "window compact checkpoint" not in payload["batch"]:
            self.send_error(400)
            return True
        if Path("mode").read_text() == "normal":
            print("summary held", flush=True)
            if not common["await_mode"]("release-summary"):
                self.send_error(504)
                return True
        self.reply(request, "The 200 synthetic checkpoints remain available in the original history.")
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), HistoryPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
