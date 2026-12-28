"""Synthetic long public reply, held open for mobile controls and Stop."""

import runpy
import ssl
from time import sleep
from http.server import ThreadingHTTPServer

shared = runpy.run_path("common")


class DockPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt != "Open the long keyboard survey." or not request.get("stream"):
            return False
        self.open_stream()
        print("dock long stream started", flush=True)
        self.delta("The public keyboard survey is underway.\n\n")
        for index in range(12):
            sentence = "The field crew checked each path, recorded the accessible entrances and marked the alternate route. "
            self.delta(f"Section {index + 1}. " + sentence * 14 + "\n\n")
            sleep(0.07)
        self.delta("End of the synthetic field survey.\n\n")
        print("dock streamed all public paragraphs", flush=True)
        if shared["await_mode"]("release-dock"):
            try:
                self.end_stream(180)
            except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
                pass
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), DockPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
