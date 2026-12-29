"""Private model with one deliberately held reply per lifecycle checkpoint."""

from http.server import ThreadingHTTPServer
import re
import runpy
import ssl

common = runpy.run_path("common")


class LifecyclePeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Stream lifecycle checkpoint ([0-9]{1,3})\.", prompt)
        if not match:
            return False
        cycle = int(match[1])
        self.open_stream()
        self.delta("The lifecycle reply has started.")
        print(f"started checkpoint {cycle}", flush=True)
        if not common["await_mode"](f"release-{cycle}", "stop"):
            return True
        try:
            self.delta("\n\nThe lifecycle reply is complete.")
            self.end_stream(18)
        except (ConnectionError, ssl.SSLEOFError):
            print(f"closed checkpoint {cycle}", flush=True)
        else:
            print(f"sent checkpoint {cycle}", flush=True)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), LifecyclePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
