"""Observe Rust closing the private model stream after the user stops a turn."""

import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")


class SteeringRecovery(common["Peer"]):
    def steering_request(self, request, messages, prompt):
        if prompt != common["STEER"] or not request.get("stream"):
            return False
        print("original model stream held for steering", flush=True)
        self.open_stream()
        self.delta("Preparing the original survey scope.\n\n")
        self.connection.settimeout(35.0)
        try:
            data = self.connection.recv(1)
        except (ConnectionResetError, ssl.SSLEOFError, ssl.SSLZeroReturnError):
            data = b""
        except TimeoutError:
            print("model stream did not close", flush=True)
            return True
        if data:
            print("unexpected data on the model stream", flush=True)
        else:
            print("stopping the turn closed the TLS model stream", flush=True)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), SteeringRecovery)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
