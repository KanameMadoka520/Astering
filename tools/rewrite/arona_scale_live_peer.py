"""Private peer with a recoverable failure and a deliberately paced reply."""

from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
import ssl
import time

common = runpy.run_path("common")


class ScalePeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt != "Write the final paced survey report.":
            return False
        state = Path("mode").read_text()
        if state == "first-503":
            print("original request failed with 503", flush=True)
            self.send_error(503)
            return True
        if state != "begin-scale":
            self.send_error(422)
            return True
        print("same request began streaming", flush=True)
        self.open_stream()
        self.delta("The paced survey report has begun.\n\n")
        if not common["await_mode"]("finish-scale", "stop") or Path("mode").read_text() == "stop":
            return True
        for index in range(1, 50):
            self.delta(
                f"Survey segment {index}. Inspect the marked crossing, water-level note, and survey timeline. "
                "These synthetic details verify a changing stream while the browser is reading older content.\n\n"
            )
            time.sleep(0.08)
        self.delta("The paced survey report has reached its final line.")
        self.end_stream(3480)
        print("stream ended with the reply saved by the app", flush=True)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ScalePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
